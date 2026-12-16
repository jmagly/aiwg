import { accountCliArgs, writeCliTestAccount } from '../helpers/cli-test-account.mjs';
import { installAccountSigning, rejectedSigningEnvironmentName } from '../helpers/account-signing.js';
// Real namespaces and filesystem controls, never a model call or host configuration change.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, existsSync, readlinkSync } from 'node:fs';
import { mkdir, writeFile, readFile, copyFile, rm, chmod, mkdtemp, symlink, readdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { childTempEnv } from '../helpers/child-temp-env.mjs';
import { signedRoleFixture } from '../fixtures/role-bundle.js';
import * as operations from '../../src/policy/authorization-operations.js';
import { emptyConfig } from '../../src/config/aiwg-config.js';
import { payloadDigest } from '../../src/effects/identity.js';
import { prepareRoleHookSettings, readRoleHookSettings, renderRoleHookSettings } from '../../src/roles/launch.js';
import { prepareRoleBoundary, requireRoleIsolation } from '../../tools/ralph-external/lib/worker-role-boundary.mjs';
import { verifyRunningRoleBoundary } from '../../tools/ralph-external/lib/worker-role-boundary-check.mjs';
import { probeVerificationIsolationCapabilities } from '../../tools/ralph-external/lib/verification-isolation.mjs';
import { resolveRoleExecutable } from '../../tools/ralph-external/lib/worker-role-grants.mjs';
import { buildWorkerIsolationArgs } from '../../tools/ralph-external/lib/worker-isolation-args.mjs';
import { buildSystemdClientEnv, resolveSystemdRun, resolveSystemdClient } from '../../tools/ralph-external/lib/systemd-client.mjs';
import { roleHookConfigArgs } from '../../src/models/worker-role-vendors.mjs';
import { testKeySeedHex } from '../unit/effects/helpers.js';
import { verifyLedger } from '../../src/effects/verify.js';
import { LedgerSigningKey } from '../../src/effects/keys.js';
import { testKey } from '../unit/effects/helpers.js';
import { readAllSegments } from '../../src/effects/reader.js';

vi.mock('../../tools/_resolve-impl.mjs', async original => {
  const actual = await original<typeof import('../../tools/_resolve-impl.mjs')>();
  const modules: Record<string, () => Promise<unknown>> = {
    'roles/worker.js': () => import('../../src/roles/worker.js'),
    'roles/launch.js': () => import('../../src/roles/launch.js'),
    'roles/tool-hook.js': () => import('../../src/roles/tool-hook.js'),
    'serve/worker-authorization.js': () => import('../../src/serve/worker-authorization.js'),
  };
  return { ...actual, importImpl: (caller: string, name: string) => modules[name]?.() ?? actual.importImpl(caller, name) };
});
const cleanup: Array<() => unknown> = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const fn of cleanup.splice(0)) await fn(); });
const capabilities = probeVerificationIsolationCapabilities({ force: true });
let reason = '';
try { requireRoleIsolation('integration', () => capabilities); } catch (e) { reason = (e as Error).message; }
const run = promisify(execFile);
async function fixture(provider = 'codex', deadlineFixture = false, executable?: string, parent?: string, scenario = 'basic') {
  const f = await signedRoleFixture('ops', new Date().toISOString(), undefined, true, parent);
  vi.stubEnv('NODE_ENV', 'test'); installAccountSigning(testKeySeedHex('a'));
  cleanup.push(f.h.cleanup);
  vi.spyOn(operations, 'authorizationReadLedger').mockResolvedValue(f.ledger);
  const cwd = f.h.dir;
  const keyRoot = await mkdtemp(join(tmpdir(), 'aiwg-role-key-')); cleanup.push(() => rm(keyRoot, { recursive: true, force: true }));
  const privateKeyPath = join(keyRoot, 'key'); await writeFile(privateKeyPath, 'synthetic authority sentinel', { mode: 0o600 });
  await mkdir(join(homedir(), '.ssh'), { recursive: true });
  await writeFile(join(homedir(), '.ssh/id_ed25519'), 'synthetic ssh sentinel', { mode: 0o600 });
  const config = emptyConfig(); config.effects = { tenant: 'local', project: 'example/repo', writer: 'fixture', keyProvider: { type: 'file', path: privateKeyPath } };
  const now = new Date().toISOString(), expiresAt = new Date(Date.now() + 86400_000).toISOString();
  config.authorization = { version: '1', default_effect: 'deny', resources: {}, roles: {}, permissions: {}, assignments: [],
    hitl: { version: '1', enabled: true, reviewedAt: now, maxAgeSeconds: 86400, expiresAt, deny: [], requireReview: [],
      profiles: { files: { categories: ['repo.read', 'docs.edit', 'repo.edit'], repos: ['example/repo'], environments: ['local'],
        resources: ['docs/**'], reversible: true, maxImpact: 'medium', expiresAt } } } };
  await writeFile(join(cwd, '.aiwg/aiwg.config'), JSON.stringify(config));
  await mkdir(join(cwd, 'docs/private'), { recursive: true });
  await mkdir(join(cwd, 'docs/public'), { recursive: true });
  await mkdir(join(cwd, 'src'));
  await writeFile(join(cwd, 'src/outside.txt'), 'out of scope');
  await writeFile(join(cwd, 'docs/public/swap.txt'), 'initial');
  await writeFile(join(cwd, 'docs/allowed.txt'), 'initial');
  await writeFile(join(cwd, 'docs/private/secret.txt'), 'must remain unreadable');
  const vendor = join(cwd, 'docs/vendor.mjs'); await copyFile('test/fixtures/role-boundary-vendor.mjs', vendor);
  const socket = createServer();
  await new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.listen(join(cwd, 'docs/authority.sock'), resolve); });
  cleanup.push(() => new Promise<void>(resolve => socket.close(() => resolve())));
  const bundlePath = join(cwd, 'bundle.json'), briefPath = join(cwd, 'brief.md');
  await writeFile(bundlePath, JSON.stringify(f.bundle));
  const brief = '---\nallowedPaths: [docs/**]\nforbiddenPaths: [docs/private/**]\nscopePolicy: reject\n---\nOffline fixture';
  await writeFile(briefPath, brief);
  const base: any = { provider, cwd, briefPath, briefDigest: payloadDigest(brief), finalPath: join(cwd, 'result'),
    accessRole: { name: f.role.name, digest: f.role.digest, bundlePath, bundleDigest: payloadDigest(JSON.stringify(f.bundle)), assignment: f.assignment },
    permissions: { ...f.role.permissions, auditLevel: f.role.auditLevel, network: 'deny', allowedPaths: ['docs/**'] } };
  const settings = await prepareRoleHookSettings(base);
  const args = provider === 'claude' ? ['--settings', settings] : roleHookConfigArgs(provider, await readFile(settings, 'utf8'));
  const invocation: any = { ...base, argv: executable ? [executable, '--version', ...args] : [process.execPath, vendor, ...args], isolation: 'systemd-unit', limits: { wallSeconds: deadlineFixture ? 5 : 30 }, envNames: ['PATH', 'HOME', 'SSH_AUTH_SOCK', 'DOCKER_HOST', 'DBUS_SESSION_BUS_ADDRESS', rejectedSigningEnvironmentName, 'XDG_RUNTIME_DIR'] };
  const context = { ...await readRoleHookSettings(invocation), outside: resolve('.worker', `escape-${Date.now()}`),
    checkScript: resolve('tools/ralph-external/lib/worker-role-boundary-check.mjs'), hookScript: resolve('tools/ralph-external/lib/worker-role-hook.mjs'), privateKeyPath, ownershipMarker: `owned-${randomUUID()}`, deadlineFixture, deadlineMarker: `aiwg-deadline-${randomUUID()}`, scenario };
  if (!executable) invocation.argv.push(Buffer.from(JSON.stringify(context)).toString('base64'));
  const boundary = await prepareRoleBoundary(invocation, { env: { ...process.env, AIWG_WORKER_INVOCATION_ID: context.ownershipMarker },
    envNames: [...invocation.envNames, 'AIWG_WORKER_INVOCATION_ID'] });
  return { context, boundary: { ...boundary, accountFile: writeCliTestAccount(cwd, testKeySeedHex('a')) }, invocation, f };
}
describe.skipIf(Boolean(reason))(`real role bwrap boundary${reason ? ` (skipped: ${reason})` : ''}`, () => {
  it('allows an in-scope file-tool Read through the real registered hook', async () => {
    const { boundary } = await fixture('claude');
    const { stdout } = await run(boundary.argv[0], accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), { timeout: 90000 });
    const hook = JSON.parse(stdout).hooks[2];
    expect(JSON.parse(hook.stdout).hookSpecificOutput, hook.stderr).toMatchObject({ permissionDecision: 'allow' });
  }, 120000);
  it('confines writes, hides secrets/sockets, blocks user-manager escapes, denies network and runs the actual hook', async () => {
    const { boundary, context, f } = await fixture();
    await expect(verifyRunningRoleBoundary(context)).rejects.toThrow('verified bwrap');
    const { stdout } = await run(boundary.argv[0], accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), { timeout: 90000, env: process.env });
    const seen = JSON.parse(stdout);
    expect(seen).toMatchObject({ runningCheck: true, allowedWrite: true, forbiddenRead: false, outsideWrite: false,
      ledgerRead: false, configuredLedgerRead: false, sshRead: false, dockerReachable: false, customSocket: false, authorityEnvironment: [],
      'systemd-run': { failed: true }, 'systemctl': { failed: true }, auditRead: false, auditWrite: false, receiptWrite: false,
      swapDecision: { status: 0, decision: 'allow' }, swapRead: false, swapWrite: false, swapRecheck: { decision: 'deny' } });
    expect(seen).toMatchObject({ scrubbedRead: { decision: 'allow' }, scrubbedOutside: { decision: 'deny' }, forgedMarker: { status: 2, decision: 'deny' },
      channelMoved: false, runWritable: false });
    expect(seen.network).not.toBe(readlinkSync('/proc/self/ns/net'));
    expect(seen.ownershipMarker).toBe(context.ownershipMarker);
    expect(seen.interfaces.filter((name: string) => name !== 'lo')).toEqual([]);
    expect(existsSync(context.outside)).toBe(false);
    expect(existsSync(context.privateKeyPath)).toBe(true);
    expect(existsSync(join(homedir(), '.ssh/id_ed25519'))).toBe(true);
    expect(await readFile(join(context.cwd, 'docs/allowed.txt'), 'utf8')).toBe('changed');
    expect(seen.hooks.slice(0, 2).map((hook: any) => [hook.status, hook.stdout ? JSON.parse(hook.stdout) : hook.stderr])).toEqual([[0, {}],
      [0, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining("Role 'ops'") } }]]);
    expect(JSON.parse(seen.hooks[2].stdout)).toEqual({});
    expect(seen.files.map((file: any) => [file.decision, file.worked])).toEqual([
      ['allow', true], ['allow', true], ['allow', true], ['deny', false], ['deny', false], ['deny', false], ['deny', false], ['allow', true]]);
    expect(await readFile(join(context.cwd, 'src/outside.txt'), 'utf8')).toBe('out of scope');
    expect(await readFile(join(context.cwd, 'docs/private/secret.txt'), 'utf8')).toBe('must remain unreadable');
    const receipts = await readdir(join(context.cwd, '.aiwg/effects/authorization'));
    expect(receipts.some(file => file.startsWith('role-audit-'))).toBe(true);
    expect(receipts.some(file => !file.startsWith('role-audit-'))).toBe(true);
    expect(await readFile(join(context.cwd, '.aiwg/activity.log'), 'utf8')).toContain('"decision":"allow"');
    const key = new LedgerSigningKey(testKey('a'));
    const verified = await verifyLedger(f.ledger, { trustedKeyids: [key.keyid], sink: null });
    expect(verified.failures).toEqual([]);
    const signed = (await readAllSegments(f.ledger.paths())).flatMap(segment => segment.lines.map(line => line.decoded!.statement.predicate));
    for (const file of receipts) {
      const path = join(context.cwd, '.aiwg/effects/authorization', file), hash = payloadDigest(await readFile(path));
      expect(signed.some(record => record.phase === 'intent' && record.target === `file:${path}@${hash}` && record.payloadDigest === hash)).toBe(true);
    }
  }, 120000);
  it.each(['claude', 'muse'])('runs the boundary check and fail-closed actual hook for %s', async provider => {
    const { boundary } = await fixture(provider);
    const { stdout } = await run(boundary.argv[0], accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), { timeout: 90000 });
    const seen = JSON.parse(stdout);
    expect(seen.runningCheck).toBe(true);
    expect(seen.hooks[1].status).toBe(0);
    expect(JSON.parse(seen.hooks[1].stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(seen.hooks[2].status).toBe(0);
    expect(provider === 'claude' ? JSON.parse(seen.hooks[2].stdout).hookSpecificOutput.permissionDecision : 'allow').toBe('allow');
    expect(seen.files.map((file: any) => [file.decision, file.worked])).toEqual([
      ['allow', true], ['allow', true], ['allow', true], ['deny', false], ['deny', false], ['deny', false], ['deny', false], ['allow', true]]);
  }, 120000);
  it('uses a single digest-bound argument fd and refuses argument tampering', async () => {
    const { boundary } = await fixture();
    expect(boundary.argv).toHaveLength(5);
    await chmod(boundary.argumentPath, 0o600);
    await writeFile(boundary.argumentPath, 'tampered');
    await expect(run(boundary.argv[0], accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), { timeout: 10000 })).rejects.toThrow();
  }, 120000);
  it('denies malformed, oversized, invalid UTF-8, slow and excess requests; removes its host socket on exit', async () => {
    const channelRoot = await mkdtemp(join(tmpdir(), 'rc-'));
    cleanup.push(() => rm(channelRoot, { recursive: true, force: true }));
    const { boundary } = await fixture('claude', false, undefined, undefined, 'channel');
    const { stdout } = await run(boundary.argv[0], accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), { timeout: 45000, env: { ...process.env, TMPDIR: channelRoot } });
    const seen = JSON.parse(stdout);
    expect(seen.protocol).toHaveLength(11);
    for (const reply of seen.protocol) expect(reply).toEqual({ decision: 'deny', reason: expect.any(String) });
    expect(await readdir(channelRoot)).toEqual([]);
  }, 120000);
  it('rechecks a signed revocation on the very next call in the same running boundary', async () => {
    const { boundary, context } = await fixture('claude', false, undefined, undefined, 'revoke');
    const child = spawn(boundary.argv[0], accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), { stdio: ['pipe', 'pipe', 'pipe'] });
    cleanup.push(() => child.kill('SIGKILL'));
    let stdout = '', stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const ready = new Promise<void>(resolve => child.stdout.on('data', chunk => { stdout += chunk; if (stdout.includes('"ready":true')) resolve(); }));
    const closed = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    await ready;
    await operations.revokeAuthorizationGrant(context.cwd, 'role-assignment');
    child.stdin.end('revoked');
    expect(await closed, stderr).toBe(0);
    const seen = JSON.parse(stdout.trim().split('\n').at(-1)!);
    expect(seen.files[0]).toMatchObject({ decision: 'allow', worked: true });
    expect(seen.afterRevocation).toEqual({ status: 0, decision: 'deny' });
  }, 120000);
  it.each(['/tmp', homedir()])('restores a scoped workspace under private %s without revealing its neighbours', async parent => {
    if (parent !== '/tmp') {
      const home = await mkdtemp(join(tmpdir(), 'h-')); cleanup.push(() => rm(home, { recursive: true, force: true }));
      vi.stubEnv('HOME', home); parent = home;
    }
    const { boundary, context } = await fixture('codex', false, undefined, parent);
    const { stdout } = await run(boundary.argv[0], accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), { timeout: 90000 });
    expect(JSON.parse(stdout)).toMatchObject({ runningCheck: true, allowedWrite: true, forbiddenRead: false, ledgerRead: false, sshRead: false });
    expect(existsSync(context.outside)).toBe(false);
  }, 120000);
  it('kills the real unit and all descendant processes at its deadline', async () => {
    const { boundary, context } = await fixture('codex', true);
    const unit = `aiwg-role-deadline-${randomUUID()}`;
    const args = buildWorkerIsolationArgs({ unit, memoryMaxGb: 1, attached: true, command: boundary.argv[0],
      args: accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), cwd: context.cwd, extraProperties: boundary.properties, envNames: [] });
    cleanup.push(async () => { await run(resolveSystemdClient('systemctl'), ['--user', 'reset-failed', unit],
      { timeout: 10000, env: { ...buildSystemdClientEnv({ envNames: [] }), XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${process.getuid!()}/bus` } }).catch(() => {}); });
    const result = await run(resolveSystemdRun(), args.slice(1), { timeout: 15000, env: { ...buildSystemdClientEnv({ envNames: [] }), XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${process.getuid!()}/bus` } })
      .then(value => ({ ...value, code: 0 }), error => error);
    expect(result.code).not.toBe(0);
    expect(result.stdout, result.stderr).toContain('"descendant":');
    const status = await run(resolveSystemdClient('systemctl'), ['--user', 'show', unit, '-p', 'Result', '-p', 'MainPID'],
      { timeout: 10000, env: { ...buildSystemdClientEnv({ envNames: [] }), XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${process.getuid!()}/bus` } });
    expect(status.stdout).toContain('Result=timeout'); expect(status.stdout).toContain('MainPID=0');
    const surviving = await run('/usr/bin/pgrep', ['-f', context.deadlineMarker], { timeout: 5000 }).then(r => r.stdout, () => '');
    expect(surviving).toBe('');
  }, 120000);
  it('runs standalone Codex sibling hosts and resources without exposing its install parents', async () => {
    const root = await mkdtemp(join(tmpdir(), 'role-standalone-'));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const release = join(root, '.codex/releases/0.172.0');
    await mkdir(join(release, 'bin'), { recursive: true }); await mkdir(join(release, 'codex-path')); await mkdir(join(release, 'codex-resources'));
    await writeFile(join(release, 'codex-package.json'), JSON.stringify({ name: '@openai/codex', version: '0.172.0' }));
    await writeFile(join(root, '.codex/private-settings'), 'must stay hidden');
    await writeFile(join(release, 'codex-resources/input'), 'resources');
    for (const name of ['bin/codex-code-mode-host', 'bin/codex-exec-server', 'codex-path/rg']) {
      await writeFile(join(release, name), '#!/bin/sh\nprintf sibling\n', { mode: 0o700 });
    }
    const executable = join(release, 'bin/codex');
    await writeFile(executable, `#!/bin/sh
set -e
release="\${0%/bin/codex}"
"$release/bin/codex-code-mode-host"
"$release/bin/codex-exec-server"
"$release/codex-path/rg"
cat "$release/codex-resources/input"
test ! -e "$release/../../private-settings"
printf changed > docs/allowed.txt
`, { mode: 0o700 });
    const { boundary, context } = await fixture('codex', false, executable);
    const { stdout } = await run(boundary.argv[0], accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), { timeout: 90000 });
    expect(stdout).toBe('siblingsiblingsiblingresources');
    expect(await readFile(join(context.cwd, 'docs/allowed.txt'), 'utf8')).toBe('changed');
    expect(boundary.grants).toContainEqual({ source: release, target: release });
    expect(boundary.grants.some((g: any) => [root, join(root, '.codex'), join(root, '.codex/releases')].includes(g.source))).toBe(false);
  }, 120000);
  it.each(['claude', 'codex', 'muse'])('starts installed %s --version using its real runtime grants and a temporary HOME', async (provider, testContext) => {
    let executable;
    try { executable = await resolveRoleExecutable(provider, process.env); }
    catch { testContext.skip(`installed ${provider} CLI unavailable`); return; }
    const { boundary } = await fixture(provider, false, executable);
    const { stdout, stderr } = await run(boundary.argv[0], accountCliArgs(boundary.accountFile, boundary.argv.slice(2), boundary.argv[1]), { timeout: 90000 });
    expect(stdout.trim()).not.toBe('');
    console.log(JSON.stringify({ vendor: provider, executable, status: 0, version: stdout.trim(), stderr: stderr.trim(),
      grants: boundary.grants.filter((g: any) => g.source.includes('/home/') || g.source.includes('/opt/')).map((g: any) => g.source) }));
  }, 120000);

  it('grants the host-selected auth file even when its source home is absent from the worker environment', async () => {
    const { context, invocation } = await fixture();
    const authHome = await mkdtemp(join(tmpdir(), 'aiwg-role-auth-')); cleanup.push(() => rm(authHome, { recursive: true, force: true }));
    const auth = join(authHome, 'auth.json'); await writeFile(auth, 'synthetic auth input', { mode: 0o600 });
    vi.stubEnv('CODEX_HOME', authHome);
    const boundary = await prepareRoleBoundary(invocation, { env: { ...childTempEnv(), HOME: homedir(), PATH: process.env.PATH }, envNames: ['HOME', 'PATH'] });
    expect(boundary.grants).toContainEqual({ source: auth, target: join(homedir(), '.codex/auth.json') });
    const options = await readFile(boundary.argumentPath, 'utf8');
    expect(options).toContain(`--setenv\0CODEX_HOME\0${join(homedir(), '.codex')}`);
  }, 120000);
  it('restores reserved captures, reuses an unchanged argument binding, and refuses tampered/aliased captures', async () => {
    const { context, invocation } = await fixture();
    await expect(prepareRoleBoundary(invocation, { inputPaths: [join(context.cwd, '.aiwg/activity.log')] })).rejects.toThrow('overlaps host audit');
    for (const path of [context.finalPath, `${context.finalPath}.last-message`]) await writeFile(path, '', { mode: 0o600 });
    const captured = await prepareRoleBoundary(invocation);
    expect(captured.grants).toContainEqual({ source: context.finalPath, target: context.finalPath, writable: true });
    expect((await prepareRoleBoundary(invocation)).argumentDigest).toBe(captured.argumentDigest);
    await chmod(captured.argumentPath, 0o600); await writeFile(captured.argumentPath, 'tampered');
    await expect(prepareRoleBoundary(invocation)).rejects.toThrow('argument binding changed');
    await rm(context.finalPath); await mkdir(context.finalPath);
    await expect(prepareRoleBoundary(invocation)).rejects.toThrow('Unsafe role output capture');
  }, 120000);
  it('refuses content-addressed settings that omit host verification, namespaces or authority protection', async () => {
    const { context, invocation } = await fixture('claude');
    const { settingsPath, ...bound } = await readRoleHookSettings(invocation);
    for (const key of ['hostNamespaces', 'verifiedBundleDigest', 'hiddenAuthorityPaths']) {
      const altered = { ...bound }; delete altered[key];
      const settings = renderRoleHookSettings(altered); await writeFile(settings.path, settings.settings, { mode: 0o400 });
      const argv = invocation.argv.map((arg: string) => arg === settingsPath ? settings.path : arg);
      await expect(prepareRoleBoundary({ ...invocation, argv })).rejects.toThrow('Role launch requires bound host namespaces');
    }
  }, 120000);
  it('refuses a grant of the canonical signing-key directory behind a configured symlink', async () => {
    const { context, invocation } = await fixture('claude');
    const keyDirectory = join(context.cwd, 'docs/key-directory'); await mkdir(keyDirectory);
    await writeFile(join(keyDirectory, 'key'), 'synthetic sentinel');
    const alias = join(context.cwd, 'key-alias'); await symlink(keyDirectory, alias);
    const config = emptyConfig(); config.effects = { keyProvider: { type: 'file', path: join(alias, 'key') } };
    await writeFile(join(context.cwd, '.aiwg/aiwg.config'), JSON.stringify(config));
    const settings = await prepareRoleHookSettings(context);
    const next = { ...invocation, argv: [process.execPath, '--settings', settings] };
    expect((await readRoleHookSettings(next)).hiddenAuthorityPaths).toContain(keyDirectory);
    await expect(prepareRoleBoundary(next)).rejects.toThrow('overlaps a private key');
  }, 120000);
  it('retains the fail-closed refusal for 50,000 uncombined mounts at the distro ceiling', async () => {
    const { boundary, context } = await fixture();
    const original = (await readFile(boundary.argumentPath, 'utf8')).split('\0'); original.pop();
    const end = original.indexOf('--');
    const position = original.indexOf('--remount-ro');
    const grants = Array.from({ length: 50000 }, (_, index) => ['--ro-bind', '/usr/bin/true', `/large/grant-file-${index}`]).flat();
    // Avoid a JS spread call's own argument limit as well as the OS argv limit.
    const all = [...original.slice(0, position), ...grants, ...original.slice(position, end), '--', process.execPath,
      '-e', "console.log(require('node:fs').readdirSync('/large').length)"];
    const bytes = Buffer.from(all.join('\0') + '\0');
    expect(bytes.length).toBeGreaterThan(2 * 1024 * 1024);
    const path = `${context.finalPath}.large.args`; await writeFile(path, bytes, { mode: 0o400 });
    await expect(run(boundary.argv[0], accountCliArgs(boundary.accountFile, [path, payloadDigest(bytes), boundary.argv[4]], boundary.argv[1]), { timeout: 60000 })).rejects.toThrow('ROLE_GRANT_LIMIT');
  }, 120000);
  it('refuses preparation when forbidden future paths prevent enough directory combining', async () => {
    const { context, invocation } = await fixture('claude');
    for (let i = 0; i < 3000; i++) await writeFile(join(context.cwd, 'docs/public', `file-${i}`), 'fixture');
    const brief = (await readFile(context.briefPath, 'utf8')).replace('docs/private/**]', 'docs/private/**, docs/**/future-secret]');
    await writeFile(context.briefPath, brief);
    context.briefDigest = invocation.briefDigest = payloadDigest(brief);
    invocation.argv[invocation.argv.indexOf('--settings') + 1] = await prepareRoleHookSettings(context);
    await expect(prepareRoleBoundary(invocation)).rejects.toThrow('ROLE_GRANT_LIMIT');
  }, 120000);

});
