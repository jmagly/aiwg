import { rejectedSigningEnvironmentName } from '../../helpers/account-signing.js';
// Authority controls: real files/sockets and descriptor integrity, no vendor or model calls.
import { mkdtemp, mkdir, writeFile, readFile, symlink, link, rm, truncate } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkHitlAuthorization } from '../../../src/policy/hitl-check.js';
import * as effects from '../../../src/effects/host.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { roleEnvironment, roleGrantIsHidden, roleWorkspaceGrants, resolveRoleExecutable, roleRuntimeGrants, roleVendorAuthGrants, roleSocketMasks } from '../../../tools/ralph-external/lib/worker-role-grants.mjs';
import { compileAccessRole } from '../../../src/roles/compile.js';
import { normalizeRoleHookPayload } from '../../../src/models/worker-role-vendors.mjs';
import * as hitl from '../../../src/policy/hitl-check.js';
import { resolveWorkerToolAction, workerRoleRuntimeForbidden } from '../../../src/roles/tool-hook.js';
import { glob } from '../../../src/policy/hitl.js';
import { launchRoleBwrap } from '../../../tools/ralph-external/lib/worker-role-exec.mjs';
import { wrapBwrapVerification } from '../../../tools/ralph-external/lib/verification-bwrap.mjs';
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() { const root = await mkdtemp(join(tmpdir(), 'role-inputs-')); roots.push(root); return root; }
describe('role named grants and bootstrap', () => {
  it.each(['claude', 'muse'])('%s permits the declared output but denies runtime metadata', async provider => {
    const cwd = await fixture(), finalPath = join(cwd, 'result.json');
    const role = compileAccessRole(await readFile('agentic/code/frameworks/ops-complete/templates/roles/ops.yaml', 'utf8'));
    const forbiddenPaths = workerRoleRuntimeForbidden({ cwd, finalPath, briefPath: join(cwd, 'brief'),
      accessRole: { bundlePath: join(cwd, 'bundle') } });
    vi.spyOn(hitl, 'checkHitlAuthorization').mockResolvedValue({ decision: 'auto-authorized',
      reason: 'fixture', policyVersion: 'sha256:' + 'a'.repeat(64), matchedProfile: 'fixture', provenance: 'project-policy' });
    const write = async (path: string, allowedPaths = ['**']) => {
      const payload = provider === 'claude' ? { tool_name: 'Write', tool_input: { file_path: path } }
        : { tool_name: 'write_file', tool_input: { path } };
      const event = normalizeRoleHookPayload(provider, { hook_event_name: 'PreToolUse', ...payload });
      return (await resolveWorkerToolAction(cwd, role, { allowedPaths, forbiddenPaths }, event)).decision;
    };
    expect(await write(finalPath)).toMatchObject({ decision: 'allow' });
    expect(await write(finalPath, ['docs/**'])).toMatchObject({ decision: 'deny' });
    for (const path of [finalPath + '.last-message', finalPath + '.stdout', finalPath + '.stderr',
      finalPath + '.worker-brief', finalPath + '.scope-records.jsonl', join(cwd, '.shell-' + 'a'.repeat(64), 'invocation.json'),
      join(cwd, 'other.scope-records.jsonl')]) {
      expect(await write(path), path).toMatchObject({ decision: 'deny', reason: expect.stringContaining('brief forbids') });
    }
  });
  it('keeps handoff, sibling manifests and hidden inputs out of broad writable subtrees', async () => {
    const cwd = await fixture(), hash = 'a'.repeat(64);
    const context = { cwd, briefPath: join(cwd, 'brief'), finalPath: join(cwd, 'result'),
      accessRole: { name: 'ops', bundlePath: join(cwd, 'bundle') },
      permissions: { sandbox: 'workspace-write', allowedPaths: ['**'] },
      hiddenAuthorityPaths: [join(cwd, 'docs/secret'), join(cwd, 'future/key.next'), join(cwd, `.shell-${hash}`)] };
    await writeFile(context.briefPath, '---\nallowedPaths: ["**"]\nscopePolicy: reject\n---\n');
    const names = [`.shell-${hash}/invocation.json`, 'nested/other.scope-records.jsonl', 'other.launch-owner',
      `nested/other.bwrap-${hash}.args`, `nested/other.role-${hash}.json`, 'result.stdout', 'result.stderr', 'result.worker-brief'];
    for (const name of [...names, 'result', 'docs/secret', 'docs/plain', 'future/plain', 'nested/plain']) {
      await mkdir(join(cwd, name, '..'), { recursive: true }); await writeFile(join(cwd, name), 'fixture');
    }
    const forbidden = workerRoleRuntimeForbidden(context);
    for (const name of names) expect(forbidden.some(pattern => glob(pattern, name)), name).toBe(true);
    const { grants } = await roleWorkspaceGrants(context);
    expect(grants.map((g: any) => g.source).sort()).toEqual(['docs/plain', 'future/plain', 'nested/plain'].map(name => join(cwd, name)));
  });
  it.each(['docs/keys/entry', 'docs/*/entry', 'docs/keys-link', 'docs/keys-link/**', 'docs/keys-link/entry'])(
    'refuses hidden authority when the only allowed path is %s', async pattern => {
      const cwd = await fixture(), keys = join(cwd, 'docs/keys'), alias = join(cwd, 'docs/keys-link');
      await mkdir(keys, { recursive: true });
      await symlink(keys, alias);
      const context = { cwd, briefPath: join(cwd, 'brief'), finalPath: join(cwd, 'result'),
        accessRole: { name: 'ops', bundlePath: join(cwd, 'bundle') },
        permissions: { sandbox: 'workspace-write', allowedPaths: [pattern] }, hiddenAuthorityPaths: [keys, alias] };
      await writeFile(context.briefPath, '---\nallowedPaths: [docs/**]\nscopePolicy: reject\n---\n');
      await expect(roleWorkspaceGrants(context)).rejects.toThrow('overlaps a private key');
    });
  it.each([
    { role: 'docs/keys/*.txt', brief: 'docs/keys/release-*', forbidden: [], refuse: true },
    { role: 'docs/**/*.txt', brief: 'docs/keys/sub/release-*', forbidden: [], refuse: true },
    { role: 'docs/keys/entry', brief: 'docs/**', forbidden: ['docs/keys'], refuse: true },
    { role: 'docs/**', brief: 'docs/**', forbidden: ['docs/keys'], refuse: true },
    { role: 'docs/**', brief: 'docs/**', forbidden: ['docs/keys/**'], refuse: false },
    { role: 'docs/keys/*.txt', brief: 'docs/keys/release-*', forbidden: ['docs/*/*.txt'], refuse: false },
    { role: 'docs/keys/*.txt', brief: 'docs/keys/*.json', forbidden: [], refuse: false },
    { role: 'docs/keys/dev-*', brief: 'docs/keys/release-*', forbidden: [], refuse: false },
  ])('checks hidden descendants for $role and $brief with exclusions $forbidden', async ({ role, brief, forbidden, refuse }) => {
    const cwd = await fixture(), keys = join(cwd, 'docs/keys');
    await mkdir(keys, { recursive: true });
    const context = { cwd, briefPath: join(cwd, 'brief'), finalPath: join(cwd, 'result'),
      accessRole: { name: 'ops', bundlePath: join(cwd, 'bundle') },
      permissions: { sandbox: 'workspace-write', allowedPaths: [role], forbiddenPaths: forbidden },
      hiddenAuthorityPaths: [keys] };
    await writeFile(context.briefPath, `---\nallowedPaths: ["${brief}"]\nscopePolicy: reject\n---\n`);
    if (refuse) await expect(roleWorkspaceGrants(context)).rejects.toThrow('overlaps a private key');
    else expect((await roleWorkspaceGrants(context)).grants).toEqual([]);
  });
  it('refuses protected directory grants while respecting inherited scope and subtree exclusions', async () => {
    const cwd = await fixture(), keys = join(cwd, 'docs/keys');
    const context = { cwd, briefPath: join(cwd, 'brief'), finalPath: join(cwd, 'result'),
      accessRole: { name: 'ops', bundlePath: join(cwd, 'bundle') },
      permissions: { sandbox: 'workspace-write', allowedPaths: ['docs/**'], inheritedAllowedPaths: ['docs/plain'] },
      hiddenAuthorityPaths: [keys] };
    await mkdir(keys, { recursive: true });
    await writeFile(join(cwd, 'docs/plain'), 'ordinary');
    await writeFile(context.briefPath, '---\nallowedPaths: [docs/**]\nscopePolicy: reject\n---\n');
    const plain = [{ source: join(cwd, 'docs/plain'), target: join(cwd, 'docs/plain'), writable: true }];
    expect((await roleWorkspaceGrants(context)).grants).toEqual(plain);
    for (const pattern of ['docs/keys', 'docs/keys/**']) {
      context.permissions.inheritedAllowedPaths = [pattern];
      await expect(roleWorkspaceGrants(context)).rejects.toThrow('overlaps a private key');
    }
    context.permissions.inheritedAllowedPaths = ['docs/**'];
    await writeFile(context.briefPath, '---\nallowedPaths: [docs/**]\nforbiddenPaths: [docs/keys/**]\nscopePolicy: reject\n---\n');
    expect((await roleWorkspaceGrants(context)).grants).toEqual(plain);
    context.permissions.inheritedAllowedPaths = ['docs/plain', 'docs/keys/entry'];
    await writeFile(context.briefPath, '---\nallowedPaths: [docs/**]\nforbiddenPaths: [docs/keys/entry]\nscopePolicy: reject\n---\n');
    expect((await roleWorkspaceGrants(context)).grants).toEqual(plain);
    context.permissions.allowedPaths = ['docs/plain', 'docs/keys/other'];
    await writeFile(context.briefPath, '---\nallowedPaths: [docs/**]\nscopePolicy: reject\n---\n');
    expect((await roleWorkspaceGrants(context)).grants).toEqual(plain);
  });
  it('projects regular file and directory masks onto every read-only alias and rejects writable ancestors', async () => {
    const source = await fixture(), file = join(source, 'key');
    await writeFile(file, 'fixture'); await mkdir(join(source, 'hidden'));
    const grants = [source, '/alias'].map(target => ({ source, target }));
    const hidden = [file, `${source}/hidden/`];
    expect(roleGrantIsHidden(grants[1], hidden)).toBe(true);
    expect(roleGrantIsHidden(grants[1], hidden, { system: true })).toBe(false);
    const roleProfile = { grants, environment: {}, hidden };
    const args = wrapBwrapVerification(['/bin/true'], { cwd: '/workspace', roleProfile });
    for (const { target } of grants) {
      const index = args.indexOf(join(target, 'key'));
      expect(args.slice(index - 2, index)).toEqual(['--ro-bind', '/dev/null']);
      expect(args[args.indexOf(join(target, 'hidden')) - 1]).toBe('--tmpfs');
    }
    expect(() => wrapBwrapVerification(['/bin/true'], { cwd: '/workspace', roleProfile: {
      ...roleProfile, grants: [{ ...grants[1], writable: true }] } })).toThrow('overlaps hidden');
  });
  it('normalizes hidden paths and mounts deduplicated record directories parent first', () => {
    const hidden = ['/run/user/42/child', '/run//user/42/'];
    expect(roleGrantIsHidden({ source: '/run/user/42/file', target: '/alias' }, hidden)).toBe(true);
    const args = wrapBwrapVerification(['/bin/true'], { cwd: '/workspace', roleProfile: {
      hidden, grants: [], environment: {}, recordDirectories: ['/records/child/', '/records/', '/records/./child'] } });
    const mounts = args.filter((_: string, i: number) => args[i - 1] === '--tmpfs');
    expect(mounts.slice(-3)).toEqual(['/records', '/records/child', '/run/user/42']);
    expect(args).not.toContain('/run/user/42/child');
  });
  it.each(['/', '/dir/..', 'relative', '/bad\0path'])('rejects invalid role mount paths %s', input => {
    expect(() => roleGrantIsHidden({ source: '/source', target: '/target' }, [input])).toThrow('invalid role');
    for (const key of ['hidden', 'recordDirectories']) expect(() => wrapBwrapVerification(['/bin/true'], {
      cwd: '/workspace', roleProfile: { grants: [], environment: {}, [key]: [input] } })).toThrow('invalid role');
  });
  it('refuses receipt signing inside a role boundary before opening a ledger or credential store', async () => {
    vi.stubEnv('AIWG_ROLE_BOUNDARY', 'bound');
    const session = vi.spyOn(effects, 'effectSession');
    expect(await checkHitlAuthorization('/unavailable', {})).toMatchObject({ decision: 'escalate',
      reason: expect.stringContaining('role-boundary-signing-unavailable') });
    expect(session).not.toHaveBeenCalled();
  });
  it.each(['/', '/tmp', '/var/tmp', '/run'])('refuses to restore a whole private authority root as the workspace: %s', async cwd => {
    await expect(roleWorkspaceGrants({ cwd, accessRole: { name: 'ops' } })).rejects.toThrow(/narrower/);
  });
  it('refuses to restore the user home itself as a workspace', async () => {
    await expect(roleWorkspaceGrants({ cwd: homedir(), accessRole: { name: 'ops' } })).rejects.toThrow('narrower');
  });
  it('drops all authority and loader handles while retaining only explicitly named ordinary variables', () => {
    const context = { envNames: ['PATH', 'API_KEY', 'SSH_AUTH_SOCK', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'DOCKER_HOST',
      'CONTAINER_HOST', 'GPG_AGENT_INFO', rejectedSigningEnvironmentName, 'NODE_OPTIONS', 'LD_PRELOAD', 'AIWG_RESOLVE_IMPL_FROM'] };
    const env = Object.fromEntries(context.envNames.map(name => [name, 'synthetic']));
    const observed = roleEnvironment(context, env, '/private/home');
    expect(observed.API_KEY).toBe('synthetic');
    for (const name of context.envNames.slice(2)) expect(observed).not.toHaveProperty(name);
    expect(observed.HOME).toBe('/private/home'); expect(observed.CODEX_HOME).toBe('/private/home/.codex');
    expect(roleEnvironment({}, {}, '/private/home').PATH).toContain('/usr/bin:/bin');
  });
  it('restores only regular vendor auth inputs read-only and rejects hardlinks/directories', async () => {
    const home = await fixture();
    for (const [provider, relative, target] of [['codex', '.codex/auth.json', '.codex/auth.json'],
      ['claude', '.claude/.credentials.json', '.claude/.credentials.json'], ['muse', '.config/muse/auth.json', '.config/muse/auth.json']]) {
      const source = join(home, relative); await mkdir(join(source, '..'), { recursive: true }); await writeFile(source, 'synthetic');
      expect(await roleVendorAuthGrants(provider, { HOME: home }, '/private')).toEqual([{ source, target: join('/private', target) }]);
      await link(source, source + '.link');
      await expect(roleVendorAuthGrants(provider, { HOME: home }, '/private')).rejects.toThrow('single regular file');
      await rm(source); await mkdir(source);
      await expect(roleVendorAuthGrants(provider, { HOME: home }, '/private')).rejects.toThrow('single regular file');
    }
    expect(await roleVendorAuthGrants('codex', { HOME: join(home, 'absent') }, '/private')).toEqual([]);
  });
  it('masks sockets in restored directories and aliases without following symlinks outside a grant', async () => {
    const home = await fixture();
    const server = createServer(); await new Promise<void>(resolve => server.listen(join(home, 'docker.sock'), resolve));
    try {
      await symlink('/run/user/0/systemd/private', join(home, 'link'));
      const grants = [{ source: home, target: '/private/one' }, { source: home, target: '/private/two' }];
      expect(await roleSocketMasks(grants)).toEqual(['/private/one/docker.sock', '/private/two/docker.sock']);
      const deep = join(home, 'a/b'); await mkdir(deep, { recursive: true }); await writeFile(join(deep, 'plain'), 'x');
      const outside = await fixture(); await symlink(home, join(outside, 'dir-link'));
      const nested = createServer(); await new Promise<void>(resolve => nested.listen(join(deep, 'n.sock'), resolve));
      try {
        expect((await roleSocketMasks([{ source: home, target: '/p' }])).sort()).toEqual(['/p/a/b/n.sock', '/p/docker.sock']);
        expect(await roleSocketMasks([{ source: join(deep, 'n.sock'), target: '/p/direct.sock' }])).toEqual(['/p/direct.sock']);
        expect(await roleSocketMasks([{ source: outside, target: '/p' }, { source: join(home, 'absent'), target: '/q' }])).toEqual([]);
      } finally { await new Promise<void>(resolve => nested.close(() => resolve())); }
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it('resolves only absolute PATH entries and the named executable/package, including Muse launcher siblings', async () => {
    const home = await fixture(), command = join(home, 'muse'); await writeFile(command, 'synthetic');
    expect(await resolveRoleExecutable('muse', { PATH: `.:${home}` })).toBe(command);
    await expect(resolveRoleExecutable('missing', { PATH: '.' })).rejects.toThrow('unavailable');
    await writeFile(join(home, '.muse-version'), '1.4.28-R10562.1'); await writeFile(join(home, 'muse-bin-1.4.28-R10562.1'), 'fixture');
    const result = await roleRuntimeGrants(command, {}, 'muse');
    expect(result.grants).toContainEqual({ source: join(home, 'muse-bin-1.4.28-R10562.1'), target: join(home, 'muse-bin-1.4.28-R10562.1') });
    await writeFile(join(home, '.muse-version'), '../escape');
    await expect(roleRuntimeGrants(command, {}, 'muse')).rejects.toThrow('Unrecognized');
  });
  it('restores a complete standalone Codex release without granting its parents or unrelated home files', async () => {
    const home = await fixture(), release = join(home, '.codex/releases/0.172.0');
    await mkdir(join(release, 'bin'), { recursive: true }); await mkdir(join(release, 'codex-path')); await mkdir(join(release, 'codex-resources'));
    for (const name of ['bin/codex', 'bin/codex-code-mode-host', 'bin/codex-exec-server', 'codex-path/rg']) await writeFile(join(release, name), 'fixture');
    const marker = join(release, 'codex-package.json'), command = join(release, 'bin/codex');
    await writeFile(marker, JSON.stringify({ name: '@openai/codex', version: '0.172.0' }));
    const result = await roleRuntimeGrants(command, { HOME: home }, 'codex');
    expect(result.grants).toContainEqual({ source: release, target: release });
    for (const path of [home, join(home, '.codex'), join(home, '.codex/releases')]) expect(result.grants.some((grant: any) => grant.source === path)).toBe(false);
    expect(result.grants.every((grant: any) => !grant.writable)).toBe(true);
    await writeFile(marker, JSON.stringify({ name: 'unrelated', version: '0.172.0' }));
    await expect(roleRuntimeGrants(command, { HOME: home }, 'codex')).rejects.toThrow('Unrecognized');
    await writeFile(marker, JSON.stringify({ version: '0.172.0' }));
    await rm(join(release, 'bin/codex-code-mode-host')); await symlink(command, join(release, 'bin/codex-code-mode-host'));
    await expect(roleRuntimeGrants(command, { HOME: home }, 'codex')).rejects.toThrow('Unsafe Codex release sibling');
  });
  it('keeps npm Codex and Claude package siblings and native Claude grants narrow', async () => {
    const home = await fixture();
    for (const provider of ['codex', 'claude']) {
      const pkg = join(home, 'node_modules', provider), command = join(pkg, 'bin/cli.js');
      await mkdir(join(pkg, 'bin'), { recursive: true }); await writeFile(join(pkg, 'package.json'), '{}'); await writeFile(command, 'fixture');
      expect((await roleRuntimeGrants(command, {}, provider)).grants).toContainEqual({ source: pkg, target: pkg });
    }
    const native = join(home, 'claude/versions/2.1.337'); await mkdir(join(native, '..'), { recursive: true }); await writeFile(native, 'fixture');
    const grants = (await roleRuntimeGrants(native, {}, 'claude')).grants;
    expect(grants).toContainEqual({ source: native, target: native });
    expect(grants.some((grant: any) => grant.source === join(home, 'claude/versions'))).toBe(false);
  });
  it('freezes verified --args bytes despite a source replacement, rejects tampering and aliases, and closes fds', async () => {
    const root = await fixture(), path = join(root, 'args');
    const bytes = Buffer.from('--ro-bind\0/\0/\0--\0/bin/true\0'); await writeFile(path, bytes);
    const pipe = new PassThrough(), observed: Buffer[] = [];
    pipe.on('data', chunk => observed.push(chunk));
    launchRoleBwrap(path, payloadDigest(bytes), (command: string, args: string[], options: any) => {
      expect(command).toBe('/usr/bin/bwrap'); expect(args).toEqual(['--args', '3', '--', '/bin/true']);
      expect(options.stdio[3]).toBe('pipe');
      writeFileSync(path, 'modified after verification');
      return { stdio: [null, null, null, pipe] };
    });
    expect(Buffer.concat(observed)).toEqual(bytes);
    await writeFile(path, 'modified after verification');
    expect(() => launchRoleBwrap(path, payloadDigest('changed'))).toThrow('digest mismatch');
    await symlink(path, path + '.link'); expect(() => launchRoleBwrap(path + '.link', payloadDigest(bytes))).toThrow();
    await writeFile(path, 'missing command\0'); expect(() => launchRoleBwrap(path, payloadDigest('missing command\0'))).toThrow('command missing');
    await writeFile(path, bytes);
    expect(() => launchRoleBwrap(path, payloadDigest(bytes), () => { throw new Error('spawn failed'); })).toThrow('spawn failed');
    await writeFile(path, bytes); await link(path, path + '.hard'); expect(() => launchRoleBwrap(path, payloadDigest(bytes))).toThrow('Unsafe');
  });
  it('refuses oversized argument files and option counts before starting bwrap', async () => {
    const root = await fixture(), path = join(root, 'too-large.args'); await writeFile(path, '');
    await truncate(path, 64 * 1024 * 1024 + 1);
    const spawn = vi.fn(() => { throw new Error('unexpected spawn'); });
    expect(() => launchRoleBwrap(path, payloadDigest(''), spawn)).toThrow('Unsafe role argument file');
    const bytes = Buffer.from([...Array.from({ length: 5000 }, () => ['--dir', '/private']).flat(), '--', '/usr/bin/true'].join('\0') + '\0');
    await writeFile(path, bytes);
    expect(() => launchRoleBwrap(path, payloadDigest(bytes), spawn)).toThrow('ROLE_GRANT_LIMIT');
    expect(spawn).not.toHaveBeenCalled();
  });
  it('never restores the host root in the shared role profile and allows paths with spaces', () => {
    const profile = { grants: [{ source: '/input with spaces', target: '/workspace/file', writable: true }],
      environment: { HOME: '/private' }, hidden: ['/private/.ssh'], sockets: ['/runtime/docker.sock'], denyNetwork: false };
    const argv = wrapBwrapVerification(['/usr/bin/true'], { home: '/private', cwd: '/workspace', roleProfile: profile });
    expect(argv).toContain('--unshare-net'); expect(argv).toContain('--clearenv');
    expect(argv).toContain('/input with spaces'); expect(argv).toContain('--remount-ro');
    expect(argv.slice(argv.indexOf('--tmpfs'), argv.indexOf('--tmpfs') + 2)).toEqual(['--tmpfs', '/']);
    expect(() => wrapBwrapVerification(['/usr/bin/true'], { home: '/private', cwd: '/workspace', roleProfile: { ...profile,
      grants: [{ source: 'relative', target: '/target' }] } })).toThrow('invalid role');
  });
  it('creates config masks before locking record parents and locks covering authority masks read-only', () => {
    const config = '/workspace/.aiwg/aiwg.config', runtime = '/run/user/42', ledger = `${runtime}/aiwg-ledger`;
    const argv = wrapBwrapVerification(['/usr/bin/true'], { home: '/private', cwd: '/workspace', roleProfile: {
      grants: [], environment: {}, recordDirectories: ['/workspace/.aiwg', ledger], hidden: [ledger, runtime, runtime, config],
    } });
    const configMask = argv.findIndex((arg: string, i: number) => arg === '--tmpfs' && argv[i + 1] === config);
    const recordLock = argv.findIndex((arg: string, i: number) => arg === '--remount-ro' && argv[i + 1] === '/workspace/.aiwg');
    expect(configMask).toBeGreaterThan(0); expect(recordLock).toBeGreaterThan(configMask);
    for (const input of [config, runtime]) {
      const mask = argv.findIndex((arg: string, i: number) => arg === '--tmpfs' && argv[i + 1] === input);
      expect(argv.slice(mask, mask + 5)).toEqual(['--tmpfs', input, '--chmod', '000', input]);
      expect(argv.findIndex((arg: string, i: number) => arg === '--remount-ro' && argv[i + 1] === input)).toBeGreaterThan(mask);
      expect(argv.filter((arg: string, i: number) => arg === '--tmpfs' && argv[i + 1] === input)).toHaveLength(1);
    }
    // The empty record mount is replaced by its hidden ancestor, so it cannot be locked afterward.
    expect(argv.some((arg: string, i: number) => arg === '--remount-ro' && argv[i + 1] === ledger)).toBe(false);
  });
});
