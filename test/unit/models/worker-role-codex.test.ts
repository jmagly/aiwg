import { installAccountSigning } from '../../helpers/account-signing.js';
// Offline Codex OS-boundary model: no real HOME, user manager or inference.
import { mkdtemp, mkdir, writeFile, readFile, readdir, readlink, rm, symlink } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileAccessRole } from '../../../src/roles/compile.js';
import { parseRolePatch } from '../../../src/roles/patch.js';
import { assertCodexRolePolicy, codexCommandDecision } from '../../../src/roles/codex.js';
import { resolveWorkerToolAction } from '../../../src/roles/tool-hook.js';
import * as hitl from '../../../src/policy/hitl-check.js';
import * as hitlConfig from '../../../src/policy/hitl-config.js';
import { prepareCodexRoleHome } from '../../../tools/ralph-external/lib/worker-role-codex-home.mjs';
import { roleBoundaryMarker, verifyRunningRoleBoundary } from '../../../tools/ralph-external/lib/worker-role-boundary-check.mjs';
import { qualifyRoleBoundary } from '../../../tools/cli/worker-role-probe.mjs';
import { workerRoleBoundary } from '../../../src/models/worker-role-runtime.mjs';
import { buildWorkerIsolationArgs } from '../../../tools/ralph-external/lib/worker-isolation-args.mjs';
import { normalizeRoleHookPayload } from '../../../src/models/worker-role-vendors.mjs';
import { loadProviderModelCapabilities, inspectWorkerInvocationProfile } from '../../../src/models/provider-policy.js';
import { assertWorkerRoleControls } from '../../../src/roles/worker.js';
import { workerRoleControlMappings } from '../../../src/models/worker-role-controls.mjs';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
import * as operations from '../../../src/policy/authorization-operations.js';
import * as runningBoundary from '../../../tools/ralph-external/lib/worker-role-boundary-check.mjs';
import { runWorkerRoleHook } from '../../../tools/ralph-external/lib/worker-role-hook.mjs';
import { workerRoleRuntimeBinding } from '../../../src/models/worker-role-runtime.mjs';
import { payloadDigest } from '../../../src/effects/identity.js';
import * as codexHome from '../../../tools/ralph-external/lib/worker-role-codex-home.mjs';
import * as namespaceProbe from '../../../tools/ralph-external/lib/verification-isolation.mjs';
import { prepareRoleBoundary } from '../../../tools/ralph-external/lib/worker-role-boundary.mjs';
import { qualifyRoleHookControls } from '../../../tools/cli/worker-role-probe.mjs';
import { prepareRoleHookSettings, renderRoleHookSettings } from '../../../src/roles/launch.js';
import { roleHookConfigArgs } from '../../../src/models/worker-role-vendors.mjs';
import { testKeySeedHex } from '../effects/helpers.js';
import { systemdClientFixture } from '../../fixtures/systemd-client.js';
import { launchIsolatedWorker } from '../../../tools/ralph-external/lib/worker-isolation.mjs';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { CodexAdapter } from '../../../tools/ralph-external/lib/codex-adapter.mjs';
import { EventEmitter } from 'node:events';

vi.mock('../../../tools/_resolve-impl.mjs', async original => {
  const actual = await original<typeof import('../../../tools/_resolve-impl.mjs')>();
  const modules: Record<string, () => Promise<unknown>> = {
    'roles/worker.js': () => import('../../../src/roles/worker.js'),
    'roles/compile.js': () => import('../../../src/roles/compile.js'),
    'roles/codex.js': () => import('../../../src/roles/codex.js'),
    'roles/tool-hook.js': () => import('../../../src/roles/tool-hook.js'),
    'roles/launch.js': () => import('../../../src/roles/launch.js'),
    'serve/worker-authorization.js': () => import('../../../src/serve/worker-authorization.js'),
  };
  return { ...actual, importImpl: (caller: string, name: string) => modules[name]?.() ?? actual.importImpl(caller, name) };
});

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const ops = () => compileAccessRole(readFileSync('agentic/code/frameworks/ops-complete/templates/roles/ops.yaml', 'utf8'));
const research = () => compileAccessRole(readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8'));
const patch = (body: string) => `*** Begin Patch\n${body}\n*** End Patch`;
async function root() { const dir = await mkdtemp(join(tmpdir(), 'aiwg-codex-boundary-')); roots.push(dir); return dir; }

describe('Codex actual tool policy', () => {
  it('audits a boundary-constrained Bash at the compiled level and refuses it outside the boundary', async () => {
    const f = await signedRoleFixture('ops', new Date().toISOString(), undefined, true);
    try {
      vi.spyOn(operations, 'authorizationReadLedger').mockResolvedValue(f.ledger);
      const bundlePath = join(f.h.dir, 'bundle.json'), briefPath = join(f.h.dir, 'brief.md');
      await writeFile(bundlePath, JSON.stringify(f.bundle));
      const brief = '---\nallowedPaths: [docs/**]\nforbiddenPaths: []\nscopePolicy: reject\n---\nRead docs.';
      await writeFile(briefPath, brief);
      const runtime = workerRoleRuntimeBinding();
      const context: any = { provider: 'codex', cwd: f.h.dir, briefPath, briefDigest: payloadDigest(brief), finalPath: join(f.h.dir, 'final'),
        permissions: { ...f.role.permissions, auditLevel: f.role.auditLevel }, runtimeDigest: runtime.digest, scriptDigest: runtime.scriptDigest,
        accessRole: { name: f.role.name, digest: f.role.digest, bundlePath, bundleDigest: payloadDigest(JSON.stringify(f.bundle)), assignment: f.assignment } };
      context.verifiedBundleDigest = context.accessRole.bundleDigest;
      const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat docs/sensitive-token-value' } };
      expect((await runWorkerRoleHook(context, event)).hookSpecificOutput.permissionDecisionReason).toContain('verified bwrap role boundary');
      const boundary = vi.spyOn(runningBoundary, 'verifyRunningRoleBoundary').mockResolvedValue(true);
      expect(await runWorkerRoleHook(context, event)).toEqual({});
      installAccountSigning(testKeySeedHex('a'));
      const config = emptyConfig();
      config.effects = { tenant: 'local', project: 'example/repo', writer: 'writer-a' };
      await writeFile(join(f.h.dir, '.aiwg/aiwg.config'), JSON.stringify(config));
      const projectDir = await root();
      await writeFile(join(projectDir, '.aiwg-location'), join(projectDir, 'missing'));
      const layers = vi.spyOn(hitlConfig, 'loadHitlLayers').mockResolvedValue({ projectDir, layers: [] });
      expect(await runWorkerRoleHook(context, event, { host: true })).toMatchObject({ decision: 'allow' });
      await expect(runWorkerRoleHook(context, { ...event, tool_name: 'read_file', tool_input: { path: 'docs/a' } },
        { host: true })).rejects.toThrow(/effect ledger/);
      layers.mockRestore();
      context.permissions.auditLevel = 'verbose';
      expect(await runWorkerRoleHook(context, event)).toEqual({});
      vi.spyOn(hitl, 'checkHitlAuthorization').mockResolvedValue({ decision: 'auto-authorized', reason: 'fixture' } as any);
      expect(await runWorkerRoleHook(context, { ...event, tool_name: 'apply_patch',
        tool_input: { command: patch('*** Update File: docs/a\n@@\n-x\n+y') } })).toEqual({});
      expect((await runWorkerRoleHook(context, { ...event, tool_name: 'mcp__read' })).hookSpecificOutput.permissionDecision).toBe('deny');
      const log = await readFile(join(f.h.dir, '.aiwg/activity.log'), 'utf8');
      expect(log).toContain('"tool":"Bash"'); expect(log).toContain('"blastRadius":"medium"');
      expect(log).toContain('"level":"standard"'); expect(log).toContain('"level":"verbose"');
      expect(log).not.toContain('sensitive-token-value');
      boundary.mockRejectedValue(new Error('namespace verification failed'));
      expect((await runWorkerRoleHook(context, event)).hookSpecificOutput.permissionDecision).toBe('deny');
    } finally { f.h.cleanup(); }
  });
  it('retains Bash identity, command input and medium impact; enforces compiled ceilings and gates', () => {
    const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat a.txt' } };
    expect(normalizeRoleHookPayload('codex', event)).toEqual(event);
    expect(codexCommandDecision(ops(), event.tool_input)).toMatchObject({ decision: { decision: 'allow' }, action: { tool: 'Bash', blastRadius: 'medium' } });
    const low = ops(); low.blastRadiusCeiling = 'low';
    expect(codexCommandDecision(low, event.tool_input).decision.decision).toBe('deny');
    const gated = ops(); gated.gates.push('medium');
    expect(codexCommandDecision(gated, event.tool_input).decision.decision).toBe('deny');
    expect(codexCommandDecision(research(), event.tool_input).decision.decision).toBe('deny');
    for (const command of ['', ' ', '\0', 42]) expect(codexCommandDecision(ops(), { command }).decision.decision).toBe('deny');
    for (const tool_name of ['mcp__read', 'Agent', 'unknown']) expect(normalizeRoleHookPayload('codex', { ...event, tool_name })).toBeNull();
  });
  it('refuses shipped and inherited individual read gates before a Codex role launch', () => {
    expect(() => assertCodexRolePolicy(research())).toThrow('cannot enforce individual read gates');
    expect(() => assertCodexRolePolicy(ops(), { gateRequiredFor: ['low'] })).toThrow("Role 'ops'");
    expect(() => assertCodexRolePolicy(ops())).not.toThrow();
    const driver: any = { qualification: { boundary: workerRoleBoundary(), adapter: { provider: 'codex',
      invocationProfiles: { direct: { controls: workerRoleControlMappings('codex', '0.172.0', { status: 'passed' }) } } } } };
    expect(() => assertWorkerRoleControls(research(), driver, 'direct')).toThrow('individual read gates');
    expect(() => assertWorkerRoleControls(ops(), driver, 'direct', { gateRequiredFor: ['low'] })).toThrow('individual read gates');
  });
  it('parses every add, update, delete and move header and rejects malformed patches', () => {
    expect(parseRolePatch(patch('*** Add File: docs/new\n+x\n*** Update File: docs/a\n*** Move to: docs/b\n@@\n-x\n+y\n*** Delete File: docs/old'))).toEqual(['docs/new', 'docs/a', 'docs/b', 'docs/old']);
    for (const input of [null, '', '*** Begin Patch\n*** End Patch', patch('*** Update File: docs/a'), patch('*** Add File: docs/a\nbad'), patch('*** Move to: a'), patch('*** Delete File: a\n+x'), patch('*** Update File: a\n*** Move to: b\n*** Move to: c\n@@\n+x'), patch('*** Add File: a\\b\n+x'), patch('*** Add File:  a\n+x'), patch('*** Add File: a\n+\0'), 'x'.repeat(262145)]) expect(() => parseRolePatch(input)).toThrow('apply_patch');
  });
  it('requires a verified boundary then checks every patch path, ancestor realpath and inherited write ceiling', async () => {
    const cwd = await root(); await mkdir(join(cwd, 'docs')); await mkdir(join(cwd, 'src'));
    await symlink(join(cwd, 'src'), join(cwd, 'docs/link'));
    vi.spyOn(hitl, 'checkHitlAuthorization').mockResolvedValue({ decision: 'auto-authorized', reason: 'fixture' } as any);
    const role = ops(), brief = { allowedPaths: ['docs/**'], forbiddenPaths: ['docs/private/**'] };
    const call = (text: unknown, verified = true, inherited?: string[]) => resolveWorkerToolAction(cwd, role, brief,
      { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: text } }, undefined, inherited, verified);
    const good = patch('*** Update File: docs/a\n@@\n-x\n+y');
    expect((await call(good, false)).decision.reason).toContain('verified bwrap role boundary');
    expect((await call(good)).decision.decision).toBe('allow');
    expect((await call(good, true, ['src/**'])).decision.decision).toBe('deny');
    for (const path of ['src/a', '../outside', 'docs/private/a', 'docs/link/new']) {
      expect((await call(patch(`*** Update File: docs/a\n*** Move to: ${path}\n@@\n-x\n+y`))).decision.decision).toBe('deny');
      expect((await call(patch(`*** Add File: docs/new\n+x\n*** Delete File: ${path}`))).decision.decision).toBe('deny');
    }
    expect((await call('bad')).decision.reason).toContain('unparseable');
    // Payload shape captured from Codex 0.172.0: absolute path, patch under `command`.
    const captured = (tool_input: object) => resolveWorkerToolAction(cwd, role, brief,
      { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input }, undefined, undefined, true);
    const command = `*** Begin Patch\n*** Update File: ${join(cwd, 'docs/a.txt')}\n@@\n-alpha\n+beta\n*** End Patch`;
    expect((await captured({ command })).decision.decision).toBe('allow');
    for (const input of [{ patch: command }, { input: command }, { command, patch: command }]) {
      expect((await captured(input)).decision.reason).toContain('unparseable');
    }
    expect((await resolveWorkerToolAction(cwd, research(), brief, { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: good } }, undefined, undefined, true)).decision.decision).toBe('deny');
  });
});

describe('Codex isolated home and running boundary proof', () => {
  it('wraps the actual command in the prepared bwrap launch without systemd namespaces', async () => {
    const clients = systemdClientFixture(); roots.push(clients.root); vi.stubEnv('PATH', clients.root);
    const spawnAsync = vi.fn(() => Object.assign(new EventEmitter(), { pid: 1234 }));
    const boundary = { argv: [process.execPath, '/fixture/worker-role-exec.mjs', '/fixture/options.args', 'sha256:bound'],
      properties: ['RuntimeMaxSec=30s'] };
    launchIsolatedWorker({ name: 'role-fixture', memoryMaxGb: 1, command: '/fixture/codex', cwd: await root(),
      isolation: { mode: 'systemd-unit' }, gate: 'disabled', attached: true, envNames: ['HOME'],
      roleProperties: boundary, spawn: () => ({ status: 0, stdout: '' }), spawnAsync });
    const submitted: any = spawnAsync.mock.calls[0];
    expect(submitted[1]).toContain('/fixture/worker-role-exec.mjs');
    expect(submitted[1]).toContain('RuntimeMaxSec=30s');
    expect(submitted[1].some((p: string) => /PrivateUsers|PrivateNetwork|ReadOnlyPaths/.test(p))).toBe(false);
  });
  it('disables nesting only in the verified executor payload and refuses changed argv', async () => {
    const f = await signedRoleFixture('ops', new Date().toISOString(), undefined, true);
    try {
      vi.stubEnv('NODE_ENV', 'test'); installAccountSigning(testKeySeedHex('a'));
      const good: any = { mode: 'bwrap', backend: 'bwrap', ...Object.fromEntries(['writeConfinement', 'homeReadIsolation', 'networkIsolation', 'noNewPrivileges', 'tmpIsolation', 'tmpWriteConfinement'].map(key => [key, 'enforced'])) };
      vi.spyOn(namespaceProbe, 'probeVerificationIsolationCapabilities').mockReturnValue(good);
      await mkdir(join(f.h.dir, 'docs')); await writeFile(join(f.h.dir, 'docs/a'), 'alpha');
      const config = emptyConfig(); config.effects = { tenant: 'local', project: 'example/repo' };
      await writeFile(join(f.h.dir, '.aiwg/aiwg.config'), JSON.stringify(config));
      const bundlePath = join(f.h.dir, 'bundle.json'), briefPath = join(f.h.dir, 'brief.md');
      await writeFile(bundlePath, JSON.stringify(f.bundle));
      const brief = '---\nallowedPaths: [docs/**]\nforbiddenPaths: []\nscopePolicy: reject\n---\nOffline'; await writeFile(briefPath, brief);
      const context: any = { provider: 'codex', cwd: f.h.dir, briefPath, briefDigest: payloadDigest(brief), finalPath: join(f.h.dir, 'final'),
        accessRole: { name: 'ops', digest: f.role.digest, bundlePath, bundleDigest: payloadDigest(JSON.stringify(f.bundle)), assignment: f.assignment },
        permissions: { ...f.role.permissions, roleName: 'ops', network: 'deny' } };
      const roleHookSettingsPath = await prepareRoleHookSettings(context);
      const selected = { model: 'fixture', effort: { value: 'high' } };
      const args = new CodexAdapter().buildWorkerArgs({ ...context, brief, selected, roleHookSettingsPath }, null, context.permissions);
      const invocation = { ...context, selected, argv: ['/usr/bin/true', ...args], limits: { wallSeconds: 30 } };
      const boundary = await prepareRoleBoundary(invocation);
      const packed = (await readFile(boundary.argumentPath)).toString().split('\0');
      expect(boundary.argv[1]).toMatch(/worker-role-exec\.mjs$/);
      expect(packed[packed.indexOf('-s') + 1]).toBe('danger-full-access');
      expect(packed).not.toContain('sandbox_workspace_write.network_access=false');
      expect(invocation.argv[invocation.argv.indexOf('-s') + 1]).toBe('workspace-write');
      expect(context.permissions.sandbox).toBe('workspace-write');
      for (const changed of [invocation.argv.filter((_, index) => index !== invocation.argv.indexOf('-s')),
        invocation.argv.map(value => value === 'workspace-write' ? 'danger-full-access' : value), [...invocation.argv, '--full-auto']]) {
        await expect(prepareRoleBoundary({ ...invocation, argv: changed })).rejects.toThrow();
      }
      context.provider = 'claude'; context.permissions.allowedPaths = ['docs/a'];
      const claudeSettings = await prepareRoleHookSettings(context);
      const warnings = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const claude = await prepareRoleBoundary({ ...invocation, argv: ['/usr/bin/true', '--settings', claudeSettings] });
      expect(warnings).toHaveBeenCalledWith(expect.stringContaining('Claude has 1 single-file writable grants'));
      expect(claude.grants).toContainEqual({ source: join(f.h.dir, 'docs/a'), target: join(f.h.dir, 'docs/a'), writable: true });
      warnings.mockClear(); context.permissions.allowedPaths = ['docs/**'];
      const directorySettings = await prepareRoleHookSettings(context);
      await prepareRoleBoundary({ ...invocation, argv: ['/usr/bin/true', '--settings', directorySettings] });
      expect(warnings.mock.calls.flat().join('')).not.toContain('single-file writable');
    } finally { f.h.cleanup(); }
  });
  it('exposes only an auth link and does not load user hooks or other user layers', async () => {
    const home = await root(), realHome = join(home, '.codex'); await mkdir(realHome);
    await writeFile(join(realHome, 'auth.json'), 'synthetic auth');
    for (const path of ['hooks.json', 'config.toml', 'plugins.json']) await writeFile(join(realHome, path), 'must not load');
    const isolated = await prepareCodexRoleHome({ HOME: home }); roots.push(isolated.home);
    expect(await readdir(isolated.home)).toEqual(['auth.json']);
    expect(await readlink(join(isolated.home, 'auth.json'))).toBe(join(realHome, 'auth.json'));
    expect(await readFile(join(isolated.home, 'hooks.json'), 'utf8').catch(() => 'absent')).toBe('absent');
    expect(await readFile(join(realHome, 'hooks.json'), 'utf8')).toBe('must not load');
    await isolated.cleanup();
    const empty = await prepareCodexRoleHome({ CODEX_HOME: join(home, 'absent') }); roots.push(empty.home);
    expect(await readdir(empty.home)).toEqual([]);
    await expect(prepareCodexRoleHome({ CODEX_HOME: 'relative' })).rejects.toThrow('absolute');
    await expect(prepareCodexRoleHome({})).rejects.toThrow('absolute');
    await rm(join(realHome, 'auth.json')); await mkdir(join(realHome, 'auth.json'));
    await expect(prepareCodexRoleHome({ HOME: home })).rejects.toThrow('regular file');
  });
  it('requires a bound marker, distinct namespaces, NoNewPrivileges and read-only root', async () => {
    const context = { finalPath: '/fixture/final', runtimeDigest: 'sha256:fixture', hostNamespaces: { mnt: 'mnt:[1]', user: 'user:[2]', net: 'net:[3]', pid: 'pid:[4]', ipc: 'ipc:[5]', uts: 'uts:[6]' }, permissions: { network: 'deny' } };
    const environment = { AIWG_ROLE_BOUNDARY: roleBoundaryMarker(context) };
    const link = async (path: string) => path.split('/').at(-1) + ':[99]';
    const read = async (path: string) => path.endsWith('status') ? 'NoNewPrivs:\t1\nCapEff:\t00000000\n' : '1 2 0:0 / / ro - tmpfs tmpfs ro\n';
    const stat = async () => { throw Object.assign(new Error('hidden'), { code: 'ENOENT' }); };
    expect(await verifyRunningRoleBoundary(context, { environment, link, read, stat })).toBe(true);
    await expect(verifyRunningRoleBoundary(context, { environment, link, read, stat: async () => ({}) })).rejects.toThrow('host authority');
    await expect(verifyRunningRoleBoundary(context, { environment: {}, link, read })).rejects.toThrow('verified bwrap');
    await expect(verifyRunningRoleBoundary({ ...context, hostNamespaces: undefined }, { environment, link, read })).rejects.toThrow('verified bwrap');
    for (const link of [async () => 'mnt:[1]', async () => 'invalid']) await expect(verifyRunningRoleBoundary(context, { environment, link, read })).rejects.toThrow('namespace');
    for (const read of [async () => '', async (path: string) => path.endsWith('status') ? 'NoNewPrivs: 1' : '1 2 0:0 / / rw - tmpfs tmpfs rw']) await expect(verifyRunningRoleBoundary(context, { environment, link, read })).rejects.toThrow('read-only root');
    expect(await verifyRunningRoleBoundary({ ...context, permissions: {} }, { environment: { AIWG_ROLE_BOUNDARY: roleBoundaryMarker(context) }, link, read, stat })).toBe(true);
    const args = buildWorkerIsolationArgs({ unit: 'aiwg-role-fixture', command: '/bin/true', memoryMaxGb: 1,
      envNames: [], managerEnvNames: ['CODEX_HOME', 'AIWG_ROLE_BOUNDARY', 'OTHER'],
      extraProperties: ['Environment=CODEX_HOME=/private', 'Environment=AIWG_ROLE_BOUNDARY=bound'] });
    expect(args).toContain('Environment=CODEX_HOME=/private');
    expect(args.filter(arg => arg.startsWith('UnsetEnvironment=')).join(' ')).not.toContain('CODEX_HOME');
  });
});

describe('Claude doctor OS-boundary qualification', () => {
  it('records the probed boundary through doctor hook qualification even with no live hook evidence', async () => {
    const adapter = structuredClone(loadProviderModelCapabilities().providers.claude.workerHealthAdapter!);
    const installation: any = { adapter, profile: 'direct-shell', cliVersion: '2.1.346' };
    const capabilities: any = { backend: 'bwrap', mode: 'bwrap', ...Object.fromEntries(['writeConfinement', 'homeReadIsolation', 'networkIsolation', 'noNewPrivileges', 'tmpIsolation', 'tmpWriteConfinement'].map(key => [key, 'enforced'])) };
    const probe = vi.spyOn(namespaceProbe, 'probeVerificationIsolationCapabilities').mockReturnValue(capabilities);
    expect((await qualifyRoleHookControls(installation, { live: false })).status).toBe('live-required');
    expect(installation.boundary).toEqual(workerRoleBoundary());
    expect(adapter.invocationProfiles!['direct-shell'].controls.roleGates.support).toBe('unqualified');
    probe.mockReturnValue({ reason: 'failed namespace proof' } as any);
    await qualifyRoleHookControls(installation, { live: false });
    expect(installation.boundary).toBeUndefined();
  });
  it.each([true, false])('records sandbox authority only when the namespace probe passes (%s)', passed => {
    const adapter = structuredClone(loadProviderModelCapabilities().providers.claude.workerHealthAdapter!);
    adapter.qualification = { status: 'qualified', evidenceRef: 'aiwg doctor --probe-workers --qualify', fixtureDigest: payloadDigest('fixture'), verifiedAt: new Date().toISOString() };
    const installation: any = { adapter, profile: 'direct-shell', boundary: { kind: 'native', identity: 'operator', digest: 'sha256:' + 'a'.repeat(64), controls: [] } };
    qualifyRoleBoundary(installation, () => { if (!passed) throw new Error('ISOLATION_UNAVAILABLE'); });
    const selection = { profile: 'direct-shell', transport: 'shell' as const, cliVersion: '2.1.346', boundary: installation.boundary };
    if (passed) {
      expect(installation.boundary).toEqual(workerRoleBoundary());
      expect(installation.boundary.controls).toContain('sandbox');
      expect(() => inspectWorkerInvocationProfile(adapter, selection)).not.toThrow();
      qualifyRoleBoundary(installation, () => { throw new Error('ISOLATION_UNAVAILABLE'); });
      expect(installation.boundary).toBeUndefined();
    } else {
      expect(installation.boundary.kind).toBe('native');
      expect(() => inspectWorkerInvocationProfile(adapter, selection)).toThrow('external enforcing boundary');
    }
  });
});
