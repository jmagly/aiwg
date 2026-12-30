import { accountCliArgs, writeCliTestAccount } from '../../helpers/cli-test-account.mjs';
import { installAccountSigning } from '../../helpers/account-signing.js';
// Offline vendor-hook payloads use real signed roles and filesystem ceilings.
import { readFileSync, readlinkSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile, symlink, rm, chmod, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as runningBoundary from '../../../tools/ralph-external/lib/worker-role-boundary-check.mjs';
import * as channel from '../../../tools/ralph-external/lib/worker-role-channel.mjs';
import { join } from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import * as operations from '../../../src/policy/authorization-operations.js';
import * as hitl from '../../../src/policy/hitl-check.js';
import * as locks from '../../../src/artifacts/prebuilt-build-lock.js';
import * as effects from '../../../src/effects/ledger.js';
import { verifyLedger } from '../../../src/effects/verify.js';
import { signWorkerRoleAudit } from '../../../src/roles/audit.js';
import { recordHitlAuthorization } from '../../../src/policy/hitl-receipt.js';
import { withWrittenFileObserver } from '../../../src/storage/written-files.js';
import { action, context as hitlContext } from '../../fixtures/policy/hitl.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { roleWorkerPermissions, assertWorkerRoleControls } from '../../../src/roles/worker.js';
import { prepareRoleHookSettings, readRoleHookSettings, renderRoleHookSettings, type RoleHookContext } from '../../../src/roles/launch.js';
import { withRoleHookLock, auditWorkerToolDecision, resolveWorkerToolAction, prepareWorkerRoleAudit } from '../../../src/roles/tool-hook.js';
import { workerRoleRuntimeBinding, workerRoleBoundary, workerRolePackageRoot } from '../../../src/models/worker-role-runtime.mjs';
import { workerRoleControlMappings } from '../../../src/models/worker-role-controls.mjs';
import { qualificationDigest } from '../../../src/models/qualification-digest.mjs';
import { runWorkerRoleHook, readRoleHookContext, workerRoleHookCommand } from '../../../tools/ralph-external/lib/worker-role-hook.mjs';
import { roleBoundaryProperties, requireRoleIsolation, checkRoleLaunchSettings, prepareRoleBoundary } from '../../../tools/ralph-external/lib/worker-role-boundary.mjs';
import * as namespaceProbe from '../../../tools/ralph-external/lib/verification-isolation.mjs';
import { buildWorkerIsolationArgs, launchIsolatedWorker } from '../../../tools/ralph-external/lib/worker-isolation.mjs';
import { ClaudeAdapter } from '../../../tools/ralph-external/lib/claude-adapter.mjs';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { testKeySeedHex } from '../effects/helpers.js';
import { compileAccessRole } from '../../../src/roles/compile.js';

vi.mock('../../../tools/_resolve-impl.mjs', async original => {
  const actual = await original<typeof import('../../../tools/_resolve-impl.mjs')>();
  const modules: Record<string, () => Promise<unknown>> = {
    'roles/worker.js': () => import('../../../src/roles/worker.js'),
    'roles/compile.js': () => import('../../../src/roles/compile.js'),
    'roles/tool-hook.js': () => import('../../../src/roles/tool-hook.js'),
    'roles/scope-records.js': () => import('../../../src/roles/scope-records.js'),
    'roles/launch.js': () => import('../../../src/roles/launch.js'),
    'models/worker-role-runtime.mjs': () => import('../../../src/models/worker-role-runtime.mjs'),
    'models/worker-role-controls.mjs': () => import('../../../src/models/worker-role-controls.mjs'),
    'serve/worker-scope.mjs': () => import('../../../src/serve/worker-scope.mjs'),
    'serve/worker-authorization.js': () => import('../../../src/serve/worker-authorization.js'),
    'policy/hitl.js': () => import('../../../src/policy/hitl.js'),
    'config/project-artifacts.js': () => import('../../../src/config/project-artifacts.js'),
  };
  return { ...actual, importImpl: (caller: string, name: string) => modules[name]?.() ?? actual.importImpl(caller, name) };
});
const cleanup: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); cleanup.splice(0).forEach(fn => fn()); });
const yaml = readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8');
const event = (tool_name = 'Read', file_path = 'docs/a.md') => ({ hook_event_name: 'PreToolUse', tool_name, tool_input: { file_path } });
const scope = { allowedPaths: ['docs/**'], forbiddenPaths: ['docs/private/**'], runtimeExcludes: [], scopePolicy: 'reject' as const };
async function fixture(gated = true, hostLedger = false) {
  installAccountSigning(testKeySeedHex('a'));
  const f = await signedRoleFixture('research', new Date().toISOString(), gated ? yaml : yaml.replace('[low, medium, high, critical]', '[]'), hostLedger);
  cleanup.push(f.h.cleanup);
  vi.spyOn(operations, 'authorizationReadLedger').mockResolvedValue(f.ledger);
  await mkdir(join(f.h.dir, 'docs/private'), { recursive: true });
  await mkdir(join(f.h.dir, 'src'));
  await writeFile(join(f.h.dir, 'docs/a.md'), 'public');
  await writeFile(join(f.h.dir, 'docs/private/a.md'), 'private');
  await writeFile(join(f.h.dir, 'src/a.md'), 'outside');
  await symlink(join(f.h.dir, 'src'), join(f.h.dir, 'docs/link'));
  const bundlePath = join(f.h.dir, 'role.json'); await writeFile(bundlePath, JSON.stringify(f.bundle));
  const briefPath = join(f.h.dir, 'brief.md');
  const brief = '---\nallowedPaths: [docs/**]\nforbiddenPaths: [docs/private/**]\nscopePolicy: reject\n---\nRead docs.';
  await writeFile(briefPath, brief);
  const context: RoleHookContext = { accessRole: { name: 'research', digest: f.role.digest, bundlePath,
    bundleDigest: payloadDigest(await readFile(bundlePath)), assignment: f.assignment },
    cwd: f.h.dir, briefPath, briefDigest: payloadDigest(brief), finalPath: join(f.h.dir, 'result.json'),
    permissions: roleWorkerPermissions(f.role, {}, scope), runtimeDigest: workerRoleRuntimeBinding().digest,
    scriptDigest: workerRoleRuntimeBinding().scriptDigest };
  context.hostNamespaces = Object.fromEntries(['mnt', 'user', 'net', 'pid', 'ipc', 'uts'].map(name => [name, readlinkSync(`/proc/self/ns/${name}`)]));
  context.verifiedBundleDigest = context.accessRole.bundleDigest;
  context.hiddenAuthorityPaths = [`/run/user/${process.getuid!()}/aiwg-ledger`, `${homedir()}/.ssh`, `${homedir()}/.gnupg`];
  vi.spyOn(runningBoundary, 'verifyRunningRoleBoundary').mockResolvedValue(true);
  return { ...f, context };
}
const autoGate = () => vi.spyOn(hitl, 'checkHitlAuthorization').mockResolvedValue({ decision: 'auto-authorized',
  reason: 'synthetic existing HITL approval', policyVersion: 'sha256:' + 'a'.repeat(64), matchedProfile: 'fixture', provenance: 'project-policy' });
const decision = (value: any) => value.hookSpecificOutput.permissionDecision;

describe('Claude per-launch role enforcement', () => {
  it('renders research settings and exact hook argv without editing user settings', async () => {
    const { context } = await fixture();
    const rendered = renderRoleHookSettings(context);
    expect(rendered.path).toMatch(/\.role-[a-f0-9]{64}\.json$/);
    const settings = JSON.parse(rendered.settings);
    expect(settings.hooks.PreToolUse[0]).toMatchObject({ matcher: '.*', hooks: [{ type: 'command', timeout: 30 }] });
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain('worker-role-hook.mjs');
    expect(await prepareRoleHookSettings(context)).toBe(rendered.path);
    expect(await prepareRoleHookSettings(context)).toBe(rendered.path);
    const argv = new ClaudeAdapter().buildWorkerArgs({ selected: { model: 'synthetic-model', effort: { value: 'medium' } },
      cwd: context.cwd, brief: 'Read docs.', roleHookSettingsPath: rendered.path }, null, context.permissions);
    expect(argv.slice(-2)).toEqual(['--settings', rendered.path]);
    expect(() => new ClaudeAdapter().buildWorkerArgs({ selected: { model: 'synthetic-model', effort: { value: 'medium' } },
      cwd: context.cwd, brief: 'Read docs.' }, null, context.permissions)).toThrow('per-launch hook settings required');
    const invocation = { ...context, argv };
    expect(await checkRoleLaunchSettings(invocation)).toMatchObject(JSON.parse(JSON.stringify(context)));
    await expect(readRoleHookSettings(invocation as any, { ...context.permissions, allowTools: [] })).rejects.toThrow('binding changed');
    expect(argv).not.toContain('--safe-mode');
    await chmod(rendered.path, 0o600); await writeFile(rendered.path, '{}');
    await expect(checkRoleLaunchSettings(invocation)).rejects.toThrow('settings changed');
    await expect(prepareRoleHookSettings(context)).rejects.toThrow('settings changed');
  });
  async function hostFixture() {
    const f = await fixture(false, true);
    const { context } = f;
    const config = emptyConfig();
    config.effects = { tenant: 'local', project: 'example/repo', writer: 'writer-a' };
    const now = new Date().toISOString(), expiresAt = new Date(Date.now() + 86400_000).toISOString();
    config.authorization = { version: '1', default_effect: 'deny', resources: {}, roles: {}, permissions: {}, assignments: [],
      hitl: { version: '1', enabled: true, reviewedAt: now, maxAgeSeconds: 86400, expiresAt, deny: [], requireReview: [],
        profiles: { read: { categories: ['repo.read'], repos: ['example/repo'], environments: ['local'], resources: ['docs/**'],
          reversible: true, maxImpact: 'low', expiresAt } } } };
    await writeFile(join(context.cwd, '.aiwg/aiwg.config'), JSON.stringify(config));
    return f;
  }
  it('executes the real command hook offline against a signed role and existing HITL policy', async () => {
    const { context } = await hostFixture();
    const encoded = Buffer.from(JSON.stringify(context)).toString('base64');
    const invoke = (payload: unknown, provider = 'claude') => new Promise<any>((resolve, reject) => {
      const encoded = Buffer.from(JSON.stringify({ ...context, provider })).toString('base64');
      const child = execFile(process.execPath, accountCliArgs(writeCliTestAccount(context.cwd, testKeySeedHex('a')), [encoded, payloadDigest(encoded)], 'tools/ralph-external/lib/worker-role-hook.mjs'),
        { timeout: 20_000, env: { ...childTempEnv(), HOME: context.cwd, AIWG_CONFIG: join(context.cwd, '.config'), PATH: process.env.PATH,
          NODE_ENV: 'test' } },
        (error, stdout, stderr) => error && (error as any).code !== 2 ? reject(error) : resolve(stdout ? JSON.parse(stdout) : {
          hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: stderr } }));
      child.stdin!.end(JSON.stringify(payload));
    });
    for (const provider of ['claude', 'codex', 'muse']) {
      const vendorEvent = (tool: string, path = 'docs/a.md') => provider === 'claude' ? event(tool, path)
        : { hook_event_name: 'PreToolUse', tool_name: { Read: 'read_file', Write: 'write_file', Edit: provider === 'codex' ? 'apply_patch' : 'edit_file' }[tool], tool_input: { path } };
      for (const payload of [vendorEvent('Write'), vendorEvent('Edit'), vendorEvent('Read', 'src/a.md'), vendorEvent('Read', 'docs/link/a.md')]) {
        const output = await invoke(payload, provider);
        expect(decision(output)).toBe('deny'); expect(output.hookSpecificOutput.permissionDecisionReason).toContain("Role 'research'");
      }
      const allowed = await invoke(vendorEvent('Read'), provider);
      expect(allowed.hookSpecificOutput.permissionDecisionReason).toContain('verified bwrap role boundary required');
    }
    await expect(readFile(join(context.cwd, '.aiwg/activity.log'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('audits Write/Edit, outside, excluded and symlink reads; the shipped research gate still refuses reads', async () => {
    const { context } = await fixture();
    const inputs = [event('Write'), event('Edit'), event('Read', 'src/a.md'), event('Read', 'docs/link/a.md'),
      event('Read', 'docs/private/a.md'), event()];
    for (const payload of inputs) {
      const output = await runWorkerRoleHook(context, payload);
      expect(decision(output)).toBe('deny');
      expect(output.hookSpecificOutput.permissionDecisionReason).toContain("Role 'research'");
    }
    const log = await readFile(join(context.cwd, '.aiwg/activity.log'), 'utf8');
    expect(log.match(/aiwg-role-decision:/g)).toHaveLength(inputs.length);
    expect(log).toContain('"level":"minimal"');
    expect(log).toContain('gate approval required');
  });
  it('allows an inside read only when the signed role and existing action gate both permit it', async () => {
    const { context } = await fixture(false); autoGate();
    expect(decision(await runWorkerRoleHook(context, event()))).toBe('allow');
    expect(await readFile(join(context.cwd, '.aiwg/activity.log'), 'utf8')).toContain('"decision":"allow"');
    // A fabricated payload category/approval/impact confers no authority.
    expect(decision(await runWorkerRoleHook(context, { ...event('Write'), category: 'repo.read', approved: true, blastRadius: 'low' }))).toBe('deny');
    vi.mocked(hitl.checkHitlAuthorization).mockResolvedValue({ decision: 'deny', reason: 'platform-constraint' } as any);
    expect(decision(await runWorkerRoleHook(context, event()))).toBe('deny');
  });
  it.each([
    ['WORKSPACE.md', 'deny', 2],
    ['docs/b.md', 'allow', 2],
    ['docs/a.md', 'allow', 1],
  ] as const)('serializes concurrent host reads of docs/a.md and %s through signed audit', async (other, expected, audits) => {
    const { context, ledger } = await hostFixture();
    vi.mocked(operations.authorizationReadLedger).mockRestore();
    context.permissions.auditLevel = 'standard';
    await writeFile(join(context.cwd, other), 'other');
    const manifest = context.finalPath + '.scope-records.jsonl';
    await writeFile(manifest, '', { mode: 0o600 });
    const server = await channel.openRoleDecisionChannel((payload: unknown, signal: AbortSignal) =>
      runWorkerRoleHook(context, payload, { host: true, signal }));
    try {
      const read = (path: string) => channel.requestRoleDecision(Buffer.from(JSON.stringify(event('Read', path))), server.path);
      const replies = await Promise.all([read('docs/a.md'), read(other)]);
      expect(replies[0]).toMatchObject({ decision: 'allow' });
      expect(replies[1]).toMatchObject({ decision: expected });
      if (expected === 'deny') expect(replies[1].reason).toContain('path outside role or brief');
      const log = await readFile(join(context.cwd, '.aiwg/activity.log'), 'utf8');
      expect(log.match(/aiwg-role-decision:/g)).toHaveLength(2);
      const files = (await readFile(manifest, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string);
      expect(new Set(files).size).toBe(files.length);
      expect(files.filter(file => file.includes('/role-audit-'))).toHaveLength(audits);
      expect(files.some(file => /authorization\/[a-f0-9]{64}\.json$/.test(file))).toBe(true);
      expect(await verifyLedger(ledger)).toMatchObject({ ok: true, failures: [] });
    } finally { await server.close(); }
  });
  it('reclaims locks after SIGKILL in both the launch directory and enclosing HITL project', async () => {
    const { context, ledger } = await hostFixture();
    const subdir = join(context.cwd, 'docs');
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { withRoleHookLock } from './dist/src/roles/tool-hook.js';
      await withRoleHookLock(process.argv[1], undefined, async () => process.kill(process.pid, 'SIGKILL'));
    `, subdir], { timeout: 10000 });
    expect(child.signal, child.stderr.toString()).toBe('SIGKILL');
    const dirs = [ledger.paths().locks, join(subdir, '.aiwg/effects/custom/locks')];
    for (const dir of dirs) {
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
      expect(await readFile(join(dir, 'role-hook.lock/owner'), 'utf8')).toMatch(new RegExp('^' + child.pid + ':'));
    }
    await expect(withRoleHookLock(subdir, undefined, async () => 'recovered')).resolves.toBe('recovered');
    for (const dir of dirs) expect(await readdir(dir)).toEqual([]);
  });
  it('bounds contention without stealing a live lock or writing a decision', async () => {
    const { context, ledger } = await hostFixture();
    const release = await locks.acquireDirectoryLock(join(ledger.paths().locks, 'role-hook.lock'));
    try {
      await expect(runWorkerRoleHook(context, event(), { host: true })).rejects.toThrow(/timed out/i);
      await expect(readFile(join(context.cwd, '.aiwg/activity.log'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await release(); }
  }, 4000);
  it.each(['role audit', 'HITL'])('publishes identical %s receipts once and refuses conflicting bytes', async kind => {
    const { context, ledger } = await hostFixture();
    const save = () => kind === 'role audit' ? signWorkerRoleAudit(context.cwd, { decision: 'allow' })
      : recordHitlAuthorization(ledger, action(), hitlContext());
    // Race publication directly, stopping before the separate ledger reconciliation.
    const published = new Error('reached intent');
    vi.spyOn(effects, 'recordIntent').mockRejectedValue(published);
    const files: string[] = [];
    await withWrittenFileObserver(async file => { files.push(file); }, () =>
      Promise.all(Array.from({ length: 8 }, () => expect(save()).rejects.toBe(published))));
    expect(files).toHaveLength(1);
    const bytes = await readFile(files[0], 'utf8');
    expect(files[0]).toContain(payloadDigest(bytes).slice(7) + '.json');
    await writeFile(files[0], '{}');
    await expect(save()).rejects.toThrow('identity conflict');
    expect(await readFile(files[0], 'utf8')).toBe('{}');
  });
  it('cancels a queued channel request before releasing the lock, without a late receipt or allow', async () => {
    const { context, ledger } = await hostFixture();
    const release = await locks.acquireDirectoryLock(join(ledger.paths().locks, 'role-hook.lock'));
    const waiting = Promise.withResolvers<void>();
    const acquire = locks.acquireDirectoryLock;
    vi.spyOn(locks, 'acquireDirectoryLock').mockImplementation((path, options) => {
      waiting.resolve();
      return acquire(path, options);
    });
    let job: Promise<unknown>;
    const server = await channel.openRoleDecisionChannel((payload: unknown, signal: AbortSignal) =>
      job = runWorkerRoleHook(context, payload, { host: true, signal }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const reply = channel.requestRoleDecision(Buffer.from(JSON.stringify(event())), server.path);
      await waiting.promise;
      vi.advanceTimersByTime(channel.ROLE_REQUEST_MS);
      expect(await reply).toEqual({ decision: 'deny', reason: 'Role authorization channel unavailable' });
      await release();
      await expect(job!).rejects.toMatchObject({ name: 'AbortError' });
      await expect(readFile(join(context.cwd, '.aiwg/activity.log'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readdir(join(context.cwd, '.aiwg/effects/authorization'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { vi.useRealTimers(); await release(); await server.close(); }
  });
  it('records exact signed host receipt writes for this launch only', async () => {
    const { context } = await fixture(false, true); autoGate();
    const config = emptyConfig();
    config.effects = { tenant: 'local', project: 'example/repo', writer: 'writer-a' };
    await writeFile(join(context.cwd, '.aiwg/aiwg.config'), JSON.stringify(config));
    const manifest = `${context.finalPath}.scope-records.jsonl`;
    await writeFile(manifest, '', { mode: 0o600 });
    expect(await runWorkerRoleHook(context, event(), { host: true })).toMatchObject({ decision: 'allow' });
    const records = (await readFile(manifest, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string);
    expect(records).toContainEqual(expect.stringMatching(/\/authorization\/role-audit-[a-f0-9]{64}\.json$/));
    expect(records).toContainEqual(expect.stringMatching(/\/custom\/segments\/[^/]+\.jsonl$/));
    expect(records).toContainEqual(expect.stringMatching(/\/custom\/index\/[a-f0-9]{64}\.json$/));
    for (const file of records) {
      expect(file.startsWith(`${context.cwd}/.aiwg/effects/`)).toBe(true);
      if (!file.endsWith('.pending')) expect((await readFile(file)).length).toBeGreaterThan(0);
    }
  });
  it('rechecks bundle and brief before every decision and preserves inherited ceilings', async () => {
    const { context, bundle } = await fixture(false); autoGate();
    context.permissions.inheritedAllowedPaths = ['src/**'];
    expect(decision(await runWorkerRoleHook(context, event()))).toBe('deny');
    delete context.permissions.inheritedAllowedPaths;
    context.permissions.allowTools = [];
    expect(decision(await runWorkerRoleHook(context, event()))).toBe('deny');
    delete context.permissions.allowTools;
    await writeFile(context.briefPath, 'changed');
    expect((await runWorkerRoleHook(context, event())).hookSpecificOutput.permissionDecisionReason).toBe("Role 'research': brief changed after resolution");
    await writeFile(context.accessRole.bundlePath, JSON.stringify({ ...bundle, roleYaml: yaml + '# tampered' }));
    expect((await runWorkerRoleHook(context, event())).hookSpecificOutput.permissionDecisionReason).toBe("Role 'research': bundle changed before launch");
  });
  it('fails closed on malformed, unknown and administrative tool calls', async () => {
    const { context, role } = await fixture(false); autoGate();
    for (const payload of [null, {}, event('Bash'), event('Admin'), event('Read', ''), { ...event(), tool_input: {} }]) {
      expect((await resolveWorkerToolAction(context.cwd, role, scope, payload)).decision.decision).toBe('deny');
    }
    const broadRole = { ...role, permissions: { ...role.permissions, allowedPaths: ['**', '.env'] } };
    expect((await resolveWorkerToolAction(context.cwd, broadRole, { ...scope, allowedPaths: ['**', '.env'], forbiddenPaths: [] }, event('Read', '.env'))).decision.reason).toContain('protected action');
    await expect(readRoleHookContext('bad', 'sha256:' + 'a'.repeat(64))).rejects.toThrow('digest mismatch');
    const encoded = Buffer.from(JSON.stringify({ ...context, scriptDigest: 'sha256:' + 'b'.repeat(64) })).toString('base64');
    await expect(readRoleHookContext(encoded, payloadDigest(encoded))).rejects.toThrow('hook changed');
    await expect(promisify(execFile)(process.execPath, accountCliArgs(writeCliTestAccount(context.cwd, testKeySeedHex('a')), ['bad', 'bad'], 'tools/ralph-external/lib/worker-role-hook.mjs'),
      { timeout: 10000, env: { ...childTempEnv(), HOME: context.cwd, PATH: process.env.PATH } })).rejects.toMatchObject({ code: 2 });
  });
  it('decodes chunked UTF-8 without changing the path being authorized and blocks oversized input', async () => {
    const { context } = await fixture(false); autoGate();
    vi.spyOn(channel, 'requestRoleDecision').mockImplementation(async bytes => {
      let payload; try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { payload = null; }
      const output = await runWorkerRoleHook(context, payload);
      return { decision: output.hookSpecificOutput.permissionDecision, reason: output.hookSpecificOutput.permissionDecisionReason };
    });
    await writeFile(join(context.cwd, 'docs/文.md'), 'public');
    const encoded = Buffer.from(JSON.stringify(context)).toString('base64');
    const args = [encoded, payloadDigest(encoded)];
    expect(await readRoleHookContext(...args)).toMatchObject(JSON.parse(JSON.stringify(context)));
    const bytes = Buffer.from(JSON.stringify(event('Read', 'docs/文.md'))), split = bytes.indexOf(Buffer.from('文')) + 1;
    let stdout = '', stderr = '';
    const out = { write: (text: string) => { stdout += text; } }, err = { write: (text: string) => { stderr += text; } };
    expect(await workerRoleHookCommand(args, Readable.from([bytes.subarray(0, split), bytes.subarray(split)]), out, err)).toBe(0);
    expect(decision(JSON.parse(stdout))).toBe('allow'); expect(stderr).toBe('');
    expect(await workerRoleHookCommand(args, Readable.from([Buffer.alloc(262145)]), out, err)).toBe(2);
    expect(stderr).toContain('input exceeds bound');
    stdout = '';
    expect(await workerRoleHookCommand(args, Readable.from(['{bad']), out, err)).toBe(0);
    expect(decision(JSON.parse(stdout))).toBe('deny');
  });
  it('checks complete Grep/Glob searches and inherited ceilings before consuming approval', async () => {
    const { context } = await fixture(false); const gate = autoGate();
    const search = (tool_name: string, path: string) => ({ hook_event_name: 'PreToolUse', tool_name, tool_input: { path, pattern: '*' } });
    await mkdir(join(context.cwd, 'docs/clean')); await writeFile(join(context.cwd, 'docs/clean/a.md'), 'public');
    await mkdir(join(context.cwd, 'docs/empty'));
    for (const tool of ['Grep', 'Glob']) {
      expect(decision(await runWorkerRoleHook(context, search(tool, 'docs/clean')))).toBe('allow');
      expect(decision(await runWorkerRoleHook(context, search(tool, 'src')))).toBe('deny');
      expect(decision(await runWorkerRoleHook(context, search(tool, 'docs')))).toBe('deny');
      expect(decision(await runWorkerRoleHook(context, search(tool, 'docs/missing')))).toBe('deny');
      expect(decision(await runWorkerRoleHook(context, search(tool, 'docs/empty')))).toBe('deny');
    }
    gate.mockClear(); context.permissions.inheritedAllowedPaths = ['src/**'];
    expect(decision(await runWorkerRoleHook(context, event()))).toBe('deny'); expect(gate).not.toHaveBeenCalled();
    context.permissions.inheritedAllowedPaths = ['docs/**'];
    expect(decision(await runWorkerRoleHook(context, event()))).toBe('allow'); expect(gate).toHaveBeenCalledTimes(1);
  });
  it('does not label an edit through a documentation symlink as a documentation action', async () => {
    const { context } = await fixture(); const gate = autoGate();
    const ops = compileAccessRole(readFileSync('agentic/code/frameworks/ops-complete/templates/roles/ops.yaml', 'utf8'));
    const result = await resolveWorkerToolAction(context.cwd, ops, { allowedPaths: ['**'], forbiddenPaths: [] }, event('Edit', 'docs/link/a.md'));
    expect(result.decision.reason).toContain('protected action'); expect(gate).not.toHaveBeenCalled();
  });
  it.each(['minimal', 'standard', 'verbose'] as const)('maps %s to atomic existing activity log detail', async level => {
    const { context, role } = await fixture(); role.auditLevel = level;
    await auditWorkerToolDecision(context.cwd, role, { decision: 'deny', reason: "Role 'research': scope refused" },
      { tool: 'Read', paths: ['docs/a.md'], blastRadius: 'low', category: 'repo.read' });
    const log = await readFile(await prepareWorkerRoleAudit(context.cwd), 'utf8');
    const record = JSON.parse(log.split('aiwg-role-decision: ')[1]);
    expect(record.level).toBe(level); expect('paths' in record).toBe(level !== 'minimal');
    expect('category' in record).toBe(level === 'verbose');
  });
});

describe('probed OS role boundary and installation binding', () => {
  it('keeps host audit/receipt records outside a bounded unit after a successful probe', async () => {
    const { context } = await fixture(false, true);
    vi.stubEnv('NODE_ENV', 'test'); installAccountSigning(testKeySeedHex('a'));
    const good: any = { mode: 'bwrap', backend: 'bwrap', ...Object.fromEntries(['writeConfinement', 'homeReadIsolation', 'networkIsolation', 'noNewPrivileges', 'tmpIsolation', 'tmpWriteConfinement'].map(key => [key, 'enforced'])) };
    const probe = vi.spyOn(namespaceProbe, 'probeVerificationIsolationCapabilities').mockReturnValue(good);
    const settings = await prepareRoleHookSettings(context);
    const invocation = { ...context, argv: [process.execPath, '--settings', settings], isolation: 'systemd-unit',
      limits: { wallSeconds: 30 }, health: { hardTimeoutSeconds: 15 } };
    const boundary = await prepareRoleBoundary(invocation);
    expect(boundary.properties).toContain('RuntimeMaxSec=15s');
    expect(boundary.grants.some((g: any) => g.source.includes('/.aiwg/activity.log') || g.source.includes('/.aiwg/effects'))).toBe(false);
    expect(boundary.grants.some((g: any) => g.writable && g.source === context.cwd)).toBe(false);
    expect(boundary.properties.some((p: string) => /Private|Paths=/.test(p))).toBe(false);
    await expect(prepareRoleBoundary({ ...invocation, isolation: 'native-sandbox' })).rejects.toThrow('OS boundary required');
    await expect(prepareRoleBoundary({ ...invocation, limits: {} })).rejects.toThrow('bounded unit runtime');
    probe.mockReturnValue({ reason: 'synthetic namespace refusal' } as any);
    await expect(prepareRoleBoundary(invocation)).rejects.toThrow('synthetic namespace refusal');
    await mkdir(join(context.cwd, 'docs/space name'));
    await expect(roleBoundaryProperties(context)).resolves.toBeDefined();
  });
  it('grants only regular scoped files and never grants symlinks or forbidden files', async () => {
    const { context } = await fixture();
    const profile = await roleBoundaryProperties(context);
    expect(profile.grants).toEqual([{ source: join(context.cwd, 'docs/a.md'), target: join(context.cwd, 'docs/a.md'), writable: false }]);
    context.permissions.sandbox = 'workspace-write';
    expect((await roleBoundaryProperties(context)).grants[0].writable).toBe(true);
    await writeFile(context.briefPath, 'unscoped');
    await expect(roleBoundaryProperties(context)).rejects.toThrow('enforced brief');
  });
  it('refuses unavailable namespace isolation with its reason, including degraded opt-in', () => {
    const probe = () => ({ reason: 'synthetic host denies user namespaces', writeConfinement: 'degraded' });
    expect(() => requireRoleIsolation('research', probe)).toThrow("Role 'research': ISOLATION_UNAVAILABLE: synthetic host denies user namespaces");
    const good = () => ({ mode: 'bwrap', backend: 'bwrap', ...Object.fromEntries(['writeConfinement', 'homeReadIsolation', 'networkIsolation', 'noNewPrivileges', 'tmpIsolation', 'tmpWriteConfinement'].map(key => [key, 'enforced'])) });
    expect(requireRoleIsolation('research', good)).toMatchObject({ networkIsolation: 'enforced' });
    expect(() => launchIsolatedWorker({ gate: { ok: true, enabled: false }, config: {}, allowDegraded: true,
      isolation: { mode: 'degraded' }, roleProperties: ['ReadOnlyPaths=/'] })).toThrow('degraded isolation is forbidden');
  });
  it('binds hook and boundary bytes in the existing qualification digest and refuses changed bindings', async () => {
    const { role } = await fixture();
    const controls = workerRoleControlMappings('claude', '2.1.337', { status: 'passed', evidence: 'synthetic' });
    const boundary = workerRoleBoundary();
    const driver: any = { qualification: { boundary, adapter: { invocationProfiles: { direct: { controls } } } } };
    expect(() => assertWorkerRoleControls(role, driver, 'direct')).not.toThrow();
    const before = qualificationDigest({ controls, boundary });
    const root = new URL('../../../', import.meta.url);
    expect(workerRolePackageRoot(new URL('src/models/worker-role-runtime.mjs', root).href)).toEqual(root);
    expect(workerRolePackageRoot(new URL('dist/src/models/worker-role-runtime.mjs', root).href)).toEqual(root);
    expect(qualificationDigest({ controls, boundary: { ...boundary, digest: 'sha256:' + 'b'.repeat(64) } })).not.toBe(before);
    controls.paths.mapping += ' changed'; expect(qualificationDigest({ controls, boundary })).not.toBe(before);
    boundary.digest = 'sha256:' + 'b'.repeat(64);
    expect(() => assertWorkerRoleControls(role, driver, 'direct')).toThrow('changed after qualification');
    for (const vendor of ['codex', 'muse']) {
      const mapping = workerRoleControlMappings(vendor, vendor === 'codex' ? '0.163.0' : '1.4.28');
      expect(mapping.roleGates.support).toBe('unqualified');
      expect(mapping.roleGates.mapping).toContain('conductor-run live probe');
    }
  });
});
