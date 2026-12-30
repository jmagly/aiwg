import { installAccountSigning } from '../../helpers/account-signing.js';
// Host-side role launch without real namespaces: hosts and CI containers that
// lack bwrap must still exercise preparation, refusals, exits and signals.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { workerRoleRuntimeBinding } from '../../../src/models/worker-role-runtime.mjs';
import { prepareRoleHookSettings, readRoleHookSettings, renderRoleHookSettings } from '../../../src/roles/launch.js';
import { ClaudeAdapter } from '../../../tools/ralph-external/lib/claude-adapter.mjs';
import * as isolation from '../../../tools/ralph-external/lib/verification-isolation.mjs';
import * as grantInputs from '../../../tools/ralph-external/lib/worker-role-grants.mjs';
import { prepareRoleBoundary, requireRoleIsolation } from '../../../tools/ralph-external/lib/worker-role-boundary.mjs';
import { ROLE_SOCKET_SOURCE, ROLE_SOCKET_TARGET } from '../../../tools/ralph-external/lib/worker-role-channel.mjs';
import { launchRoleBwrap, readRoleArguments, workerRoleExecCommand } from '../../../tools/ralph-external/lib/worker-role-exec.mjs';
import { ROLE_PROXY_SOURCE, ROLE_PROXY_TARGET } from '../../../tools/ralph-external/lib/worker-role-network-policy.mjs';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
import { testKeySeedHex } from '../effects/helpers.js';

vi.mock('../../../tools/_resolve-impl.mjs', async original => {
  const actual = await original<typeof import('../../../tools/_resolve-impl.mjs')>();
  const modules: Record<string, () => Promise<unknown>> = {
    'roles/worker.js': () => import('../../../src/roles/worker.js'),
    'roles/launch.js': () => import('../../../src/roles/launch.js'),
    'roles/tool-hook.js': () => import('../../../src/roles/tool-hook.js'),
    'serve/worker-authorization.js': () => import('../../../src/serve/worker-authorization.js'),
  };
  return { ...actual, importImpl: (caller: string, name: string) => modules[name]?.() ?? actual.importImpl(caller, name) };
});
const cleanup: Array<() => unknown> = [];
const temp = tmpdir();
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const fn of cleanup.splice(0)) await fn(); });
const proxyNames = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
const enforced: any = { mode: 'bwrap', backend: 'bwrap', reason: 'fixture', ...Object.fromEntries(['writeConfinement',
  'homeReadIsolation', 'networkIsolation', 'noNewPrivileges', 'tmpIsolation', 'tmpWriteConfinement'].map(key => [key, 'enforced'])) };
const hostHidden = (cwd: string) => [`/run/user/${process.getuid!()}/aiwg-ledger`, `${homedir()}/.ssh`, `${homedir()}/.gnupg`,
  '/dev/tpm0', '/dev/tpmrm0', `${homedir()}/.config/aiwg/security`, `${homedir()}/.local/share/keyrings`,
  join(cwd, '.aiwg-location'), join(cwd, '.aiwg/aiwg.config'), join(cwd, '.aiwg/security'),
  join(cwd, 'signing-key'), join(cwd, 'signing-key.next'), '/run/dbus', '/run/pcscd', '/run/systemd', `/run/user/${process.getuid!()}`];

async function signed() {
  const f = await signedRoleFixture('ops', new Date().toISOString(), undefined, true); cleanup.push(f.h.cleanup);
  vi.stubEnv('NODE_ENV', 'test'); installAccountSigning(testKeySeedHex('a'));
  for (const name of proxyNames) vi.stubEnv(name, undefined);
  const cwd = f.h.dir, config = emptyConfig(); config.effects = { tenant: 'local', project: 'example/repo' };
  await writeFile(join(cwd, '.aiwg/aiwg.config'), JSON.stringify(config));
  await mkdir(join(cwd, 'docs')); await writeFile(join(cwd, 'docs/a'), 'alpha');
  const bundlePath = join(cwd, 'bundle.json'), briefPath = join(cwd, 'brief.md');
  const brief = '---\nallowedPaths: [docs/**]\nforbiddenPaths: []\nscopePolicy: reject\n---\nOffline';
  await writeFile(bundlePath, JSON.stringify(f.bundle)); await writeFile(briefPath, brief);
  return { cwd, brief, briefPath, role: f.role,
    accessRole: { name: f.role.name, digest: f.role.digest, bundlePath, bundleDigest: payloadDigest(JSON.stringify(f.bundle)), assignment: f.assignment } };
}

describe('role boundary preparation', () => {
  async function prepared(permissions: Record<string, unknown> = {}, hidden?: (cwd: string) => string[]) {
    const f = await signed();
    vi.spyOn(isolation, 'probeVerificationIsolationCapabilities').mockReturnValue(enforced);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const base: any = { provider: 'claude', cwd: f.cwd, briefPath: f.briefPath, briefDigest: payloadDigest(f.brief), finalPath: join(f.cwd, 'final'),
      accessRole: f.accessRole, permissions: { ...f.role.permissions, roleName: f.role.name, network: 'deny', allowedPaths: ['docs/**'], ...permissions } };
    const settings = await prepareRoleHookSettings(base);
    const invocation: any = { ...base, argv: ['/usr/bin/true', '--settings', settings], isolation: 'systemd-unit', limits: { wallSeconds: 30 }, envNames: ['PATH', 'HOME'] };
    if (hidden) {
      const context = await readRoleHookSettings(invocation);
      const rendered = renderRoleHookSettings({ ...context, hiddenAuthorityPaths: hidden(f.cwd) });
      await writeFile(rendered.path, rendered.settings, { mode: 0o400 });
      invocation.argv[2] = rendered.path;
    }
    return { ...f, invocation };
  }
  it('launches a profile with existing project config and the host-registry hidden list', async () => {
    const { invocation, cwd } = await prepared({}, hostHidden);
    await writeFile(join(cwd, '.aiwg-location'), '.aiwg\n');
    const boundary = await prepareRoleBoundary(invocation);
    for (const path of [join(cwd, '.aiwg/aiwg.config'), join(cwd, '.aiwg-location')]) {
      expect(boundary.grants.some((g: any) => g.source === path || g.target === path)).toBe(false);
    }
    const args = (await readFile(boundary.argumentPath, 'utf8')).split('\0');
    for (const path of hostHidden(cwd)) {
      expect(args.some((arg: string, index: number) => arg === '--tmpfs'
        && (path === args[index + 1] || path.startsWith(`${args[index + 1]}/`))
        && args[index + 2] === '--chmod' && args[index + 3] === '000' && args[index + 4] === args[index + 1])).toBe(true);
    }
    const pipe = new (await import('node:stream')).PassThrough();
    const spawnChild = vi.fn((_command: string, _args: string[], _options: unknown) => ({ stdio: [null, null, null, pipe] }));
    launchRoleBwrap(boundary.argumentPath, boundary.argumentDigest, spawnChild, '/synthetic/decision.sock');
    expect(spawnChild).toHaveBeenCalledOnce();
    expect(spawnChild.mock.calls[0][0]).toBe('/usr/bin/bwrap');
  });
  it('keeps legacy project config and location read-only under a writable workspace', async () => {
    const { invocation, cwd } = await prepared({ sandbox: 'workspace-write' });
    await writeFile(join(cwd, '.aiwg-location'), '.aiwg\n');
    const boundary = await prepareRoleBoundary(invocation);
    for (const path of [join(cwd, '.aiwg/aiwg.config'), join(cwd, '.aiwg-location')]) {
      expect(boundary.grants).toContainEqual({ source: path, target: path });
    }
  });
  it('excludes guard manager connections from the sandbox environment even when explicitly named', async () => {
    const { invocation } = await prepared();
    const connections = { XDG_RUNTIME_DIR: '/synthetic/runtime', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/synthetic/bus',
      SYSTEMD_BUS_ADDRESS: 'unix:path=/synthetic/systemd' };
    for (const [name, value] of Object.entries(connections)) vi.stubEnv(name, value);
    const envNames = [...invocation.envNames, ...Object.keys(connections)];
    const boundary = await prepareRoleBoundary(invocation, { envNames });
    const args = (await readFile(boundary.argumentPath, 'utf8')).split('\0');
    expect(args).toContain('--clearenv');
    for (const [name, value] of Object.entries(connections)) {
      expect(args).not.toContain(name);
      expect(args).not.toContain(value);
    }
    expect(args).toContain('HOME'); expect(args).toContain('PATH');
    expect(invocation.envNames).toEqual(['PATH', 'HOME']);
  });
  it('never exposes hidden config through writable workspace grants', async () => {
    const { invocation, cwd } = await prepared({ sandbox: 'workspace-write', allowedPaths: ['**'] }, hostHidden);
    await writeFile(join(cwd, '.aiwg-location'), '.aiwg\n');
    await writeFile(invocation.briefPath, '---\nallowedPaths: ["**"]\nforbiddenPaths: []\nscopePolicy: reject\n---\nOffline');
    // Rebind the fixture after broadening its brief, as a real resolution would.
    const context = { ...await readRoleHookSettings(invocation), briefDigest: payloadDigest(await readFile(invocation.briefPath)) };
    const rendered = renderRoleHookSettings(context);
    await writeFile(rendered.path, rendered.settings, { mode: 0o400 });
    invocation.briefDigest = context.briefDigest; invocation.argv[2] = rendered.path;
    const boundary = await prepareRoleBoundary(invocation);
    expect(boundary.grants.some((g: any) => g.writable && g.source === join(cwd, 'docs'))).toBe(true);
    expect(boundary.grants.some((g: any) => g.writable && [cwd, join(cwd, '.aiwg'), join(cwd, '.aiwg/aiwg.config')].includes(g.source))).toBe(false);
    const args = (await readFile(boundary.argumentPath, 'utf8')).split('\0');
    const mask = args.indexOf(join(cwd, '.aiwg/aiwg.config'));
    expect(args.slice(mask - 1, mask + 4)).toEqual(['--tmpfs', join(cwd, '.aiwg/aiwg.config'), '--chmod', '000', join(cwd, '.aiwg/aiwg.config')]);
    expect(mask).toBeGreaterThan(args.lastIndexOf('--bind'));
  });
  it('omits optional system inputs whose source or target is hidden, including runtime aliases', async () => {
    const { invocation } = await prepared({}, hostHidden);
    vi.spyOn(grantInputs, 'roleSystemGrants').mockResolvedValue([
      { source: '/run/systemd/resolve/stub-resolv.conf', target: '/etc/resolv.conf' },
      { source: `/run/user/${process.getuid!()}/resolver`, target: '/etc/hosts' },
      { source: '/synthetic/ordinary', target: '/run/dbus/alias' },
    ]);
    const boundary = await prepareRoleBoundary(invocation);
    expect(boundary.grants.some((g: any) => ['/etc/resolv.conf', '/etc/hosts', '/run/dbus/alias'].includes(g.target))).toBe(false);
  });
  it.each(['runtime', 'auth', 'capture', 'input'])('still refuses a required %s grant inside hidden authority', async family => {
    const { invocation } = await prepared({}, cwd => [...hostHidden(cwd), join(cwd, 'final')]);
    const path = `/run/user/${process.getuid!()}/required`;
    if (family === 'runtime') vi.spyOn(grantInputs, 'roleRuntimeGrants').mockResolvedValue({ executable: path, grants: [{ source: path, target: '/synthetic/cli' }] });
    if (family === 'auth') vi.spyOn(grantInputs, 'roleVendorAuthGrants').mockResolvedValue([{ source: path, target: '/synthetic/auth' }]);
    if (family === 'capture') await writeFile(invocation.finalPath, '');
    await expect(prepareRoleBoundary(invocation, family === 'input' ? { inputPaths: [join(invocation.cwd, '.aiwg/aiwg.config')] } : {}))
      .rejects.toThrow('overlaps a private key');
  });
  it('rejects a required non-system directory above a hidden authority path', async () => {
    const { invocation } = await prepared({}, cwd => [join(cwd, 'runtime/key.next')]);
    const source = join(invocation.cwd, 'runtime');
    vi.spyOn(grantInputs, 'roleRuntimeGrants').mockResolvedValue({ executable: '/usr/bin/true', grants: [{ source, target: '/alias' }] });
    await expect(prepareRoleBoundary(invocation)).rejects.toThrow('overlaps a private key');
  });
  it('names a missing capability or a different backend', () => {
    expect(() => requireRoleIsolation('ops', () => ({ ...enforced, networkIsolation: 'unavailable' }))).toThrow(/ISOLATION_UNAVAILABLE.*networkIsolation/);
    expect(() => requireRoleIsolation('ops', () => ({ ...enforced, backend: 'systemd' }))).toThrow('bwrap required');
    expect(requireRoleIsolation('ops', () => enforced)).toBe(enforced);
  });
  it('grants the egress proxy only to a role that may use the network', async () => {
    const online = await prepared({ network: 'allow' });
    const boundary = await prepareRoleBoundary(online.invocation);
    expect(boundary.grants).toContainEqual({ source: ROLE_PROXY_SOURCE, target: ROLE_PROXY_TARGET });
    expect(await readFile(boundary.argumentPath, 'utf8')).not.toContain('--deny-network');
    const offline = await prepared();
    const denied = await prepareRoleBoundary(offline.invocation);
    expect(denied.grants).not.toContainEqual({ source: ROLE_PROXY_SOURCE, target: ROLE_PROXY_TARGET });
    expect(await readFile(denied.argumentPath, 'utf8')).toContain('--deny-network');
    expect(denied.properties).toContain('RuntimeMaxSec=30s');
  });
  it('requires a bounded runtime and the unit boundary', async () => {
    const { invocation } = await prepared();
    await expect(prepareRoleBoundary({ ...invocation, limits: {} })).rejects.toThrow('bounded unit runtime required');
    await expect(prepareRoleBoundary({ ...invocation, limits: { wallSeconds: 30 }, health: { hardTimeoutSeconds: 0 } })).rejects.toThrow('bounded unit runtime required');
    await expect(prepareRoleBoundary({ ...invocation, isolation: 'process-group' })).rejects.toThrow('systemd-unit OS boundary required');
  });
  it('never grants host audit records', async () => {
    const { invocation, cwd } = await prepared();
    await prepareRoleBoundary(invocation);
    await expect(prepareRoleBoundary(invocation, { inputPaths: [join(cwd, '.aiwg/activity.log')] })).rejects.toThrow('overlaps host audit');
  });
  it('reuses an unchanged argument file and refuses a changed one', async () => {
    const { invocation } = await prepared();
    const first = await prepareRoleBoundary(invocation);
    expect((await prepareRoleBoundary(invocation)).argumentDigest).toBe(first.argumentDigest);
    await chmod(first.argumentPath, 0o600); await writeFile(first.argumentPath, 'tampered');
    await expect(prepareRoleBoundary(invocation)).rejects.toThrow('argument binding changed');
  });
  it('grants reserved output files and refuses aliased ones', async () => {
    const { invocation, cwd } = await prepared();
    await writeFile(invocation.finalPath, '', { mode: 0o600 });
    expect((await prepareRoleBoundary(invocation)).grants).toContainEqual({ source: invocation.finalPath, target: invocation.finalPath, writable: true });
    await link(invocation.finalPath, join(cwd, 'alias'));
    await expect(prepareRoleBoundary(invocation)).rejects.toThrow('Unsafe role output capture');
    await rm(join(cwd, 'alias')); await rm(invocation.finalPath);
    await symlink(join(cwd, 'docs/a'), invocation.finalPath);
    await expect(prepareRoleBoundary(invocation)).rejects.toThrow('Unsafe role output capture');
  });
});

describe('role argument file', () => {
  async function file(args: string[]) {
    const root = await mkdtemp(join(tmpdir(), 'aiwg-role-args-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
    const bytes = Buffer.from(args.join('\0') + '\0'), path = join(root, 'args');
    await writeFile(path, bytes);
    return { root, path, hash: payloadDigest(bytes) };
  }
  it('is consumed once, even when its digest or type is wrong', async () => {
    const good = await file(['--', '/usr/bin/true']);
    expect(readRoleArguments(good.path, good.hash).toString()).toBe('--\0/usr/bin/true\0');
    await expect(stat(good.path)).rejects.toMatchObject({ code: 'ENOENT' });
    const changed = await file(['--', '/usr/bin/true']);
    expect(() => readRoleArguments(changed.path, 'sha256:other')).toThrow('digest mismatch');
    await expect(stat(changed.path)).rejects.toMatchObject({ code: 'ENOENT' });
    const aliased = await file(['--', '/usr/bin/true']);
    await link(aliased.path, join(aliased.root, 'alias'));
    expect(() => readRoleArguments(aliased.path, aliased.hash)).toThrow('Unsafe role argument file');
  });
  it('refuses a missing command, a relative command and an oversized grant list before spawning', async () => {
    const spawnChild = vi.fn();
    for (const [args, message] of [[['--unshare-all'], 'command missing'], [['--', 'true'], 'command missing'],
      [[...Array(8901).fill('--x'), '--', '/usr/bin/true'], 'ROLE_GRANT_LIMIT']] as const) {
      const f = await file([...args]);
      expect(() => launchRoleBwrap(f.path, f.hash, spawnChild as any)).toThrow(message);
    }
    expect(spawnChild).not.toHaveBeenCalled();
  });
});

describe('role host executor', () => {
  // The stand-in receives the same options bwrap would, then runs `script` as the role process.
  async function launch(script: string, { network = 'deny', changeBrief = false, spawnChild, onSpawn }: {
    network?: string; changeBrief?: boolean; spawnChild?: any; onSpawn?: (child: any) => void } = {}) {
    // Unix socket paths are limited to 107 bytes, so launches must not nest their temp folders.
    vi.stubEnv('TMPDIR', temp);
    const f = await signed(), launchTemp = await mkdtemp(join(temp, 'rh-'));
    cleanup.push(() => rm(launchTemp, { recursive: true, force: true }));
    vi.stubEnv('TMPDIR', launchTemp);
    const runtime = workerRoleRuntimeBinding();
    const context = { permissions: { network }, cwd: f.cwd, briefPath: f.briefPath, briefDigest: payloadDigest(f.brief),
      runtimeDigest: runtime.digest, scriptDigest: runtime.scriptDigest, accessRole: f.accessRole };
    const args = ['--ro-bind', ROLE_SOCKET_SOURCE, ROLE_SOCKET_TARGET,
      ...(network === 'deny' ? [] : ['--ro-bind', ROLE_PROXY_SOURCE, ROLE_PROXY_TARGET]), '--', '/usr/bin/true'];
    const bytes = Buffer.from(args.join('\0') + '\0'), path = join(f.cwd, 'args');
    await writeFile(path, bytes);
    if (changeBrief) await writeFile(f.briefPath, 'changed');
    const calls: any[] = [], signals: string[] = [];
    let errors = '';
    const before = ['SIGTERM', 'SIGINT', 'SIGHUP'].map(name => process.listenerCount(name));
    const code = await workerRoleExecCommand([path, payloadDigest(bytes), Buffer.from(JSON.stringify(context)).toString('base64')],
      { write: (value: string) => { errors += value; } } as any, { propagateSignal: (signal: string) => { signals.push(signal); },
        spawnChild: spawnChild ?? ((command: string, argv: string[], options: any) => {
          calls.push({ command, argv, options });
          const child = spawn(process.execPath, ['--input-type=module', '-e', `import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
const options = readFileSync(3, 'utf8').split('\\0');
const socket = options[options.indexOf(${JSON.stringify(ROLE_SOCKET_TARGET)}) - 1];
const ask = payload => new Promise((resolve, reject) => {
  const client = createConnection(socket); let reply = '';
  client.on('error', reject); client.on('data', chunk => { reply += chunk; }); client.on('end', () => resolve(JSON.parse(reply)));
  client.write(JSON.stringify(payload) + '\\0');
});
${script}`], { ...options, stdio: ['ignore', 'pipe', 'inherit', 'pipe'] });
          onSpawn?.(child);
          return child;
        }) });
    expect(['SIGTERM', 'SIGINT', 'SIGHUP'].map(name => process.listenerCount(name))).toEqual(before);
    expect((await readdir(launchTemp)).filter(name => name.startsWith('aiwg-role-host-'))).toEqual([]);
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    return { code, errors, signals, calls };
  }
  it('replaces only the socket placeholder, scrubs the environment and returns the exit code', async () => {
    const result = await launch(`process.exitCode = options.includes(${JSON.stringify(ROLE_SOCKET_SOURCE)}) ? 9 : 7;`);
    expect(result).toMatchObject({ code: 7, signals: [], errors: expect.stringContaining('network denied includes the vendor model endpoint') });
    expect(result.calls[0]).toMatchObject({ command: '/usr/bin/bwrap', argv: ['--args', '3', '--', '/usr/bin/true'], options: { env: { PATH: '/usr/bin:/bin' } } });
  });
  it('opens the proxy for a role with network access', async () => {
    const result = await launch(`const { statSync } = await import('node:fs');
process.exitCode = statSync(options[options.indexOf(${JSON.stringify(ROLE_PROXY_TARGET)}) - 1]).isSocket() ? 0 : 9;`, { network: 'allow' });
    expect(result).toMatchObject({ code: 0, errors: '' });
  });
  it('restores a reported signal only when the exit code agrees', async () => {
    const report = (code: number) => `const reply = await ask({ roleProcessExit: { code: null, signal: 'SIGTERM' } });
process.exitCode = reply.decision === 'allow' ? ${code} : 9;`;
    expect(await launch(report(143))).toMatchObject({ code: 143, signals: ['SIGTERM'] });
    expect(await launch(report(3))).toMatchObject({ code: 3, signals: [] });
  });
  it('denies a malformed tool request through the host hook', async () => {
    expect(await launch(`process.exitCode = (await ask({ tool_name: 'Nope' })).decision === 'deny' ? 0 : 9;`)).toMatchObject({ code: 0 });
  });
  it('passes a host signal to the role process', async () => {
    const result = await launch(`console.log('ready'); setInterval(() => {}, 1000);`, {
      onSpawn: child => { void once(child.stdout, 'data').then(() => process.listeners('SIGTERM').at(-1)!('SIGTERM' as any)); } });
    expect(result).toMatchObject({ code: 1, signals: ['SIGTERM'] });
  });
  it('refuses a changed brief before spawning, and reports a failed spawn', async () => {
    const spawnChild = vi.fn();
    expect(await launch('', { changeBrief: true, spawnChild })).toMatchObject({ code: 1, errors: expect.stringContaining('brief changed before launch') });
    expect(spawnChild).not.toHaveBeenCalled();
    const failed = await launch('', { spawnChild: (_command: string, argv: string[], options: any) => spawn('/missing/bwrap', argv, options) });
    expect(failed).toMatchObject({ code: 1, errors: expect.stringContaining('ENOENT') });
  });
});

describe('Claude direct worker model IDs', () => {
  const build = (model: string) => new ClaudeAdapter().buildWorkerArgs({ cwd: '/workspace', brief: 'Check.', selected: { model, effort: { value: 'medium' } } } as any, null);
  it.each(['claude-sonnet-4-6', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-4-5-20250929', 'claude-3-5-sonnet-20241022'])('accepts the fixed ID %s', model => {
    const args = build(model); expect(args[args.indexOf('--model') + 1]).toBe(model);
  });
  it.each(['claude-sonnet-4', 'claude-sonnet-4-5', 'claude-haiku-3', 'claude-sonnet-latest', 'sonnet', 'sonnet[1m]'])('refuses the moving alias %s', model => {
    expect(() => build(model)).toThrow('moving alias');
  });
});
