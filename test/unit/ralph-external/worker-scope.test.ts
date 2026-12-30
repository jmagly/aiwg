// Offline result-boundary scope regressions using the existing fake worker.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir, rename, unlink, chmod, symlink, truncate } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rm } from '../../helpers/worker-capture-cleanup.mjs';
import { workerInvocationFixture } from '../../fixtures/worker-single-invocation.js';
import { readWorkerScope, captureWorkerScope, inspectWorkerScope } from '../../../src/serve/worker-scope.mjs';
import { parseWorkerVerificationArgs } from '../../../tools/ralph-external/lib/worker-verification-cli.mjs';
import { requireWorkerScope } from '../../../tools/ralph-external/lib/worker-delivery-guards.mjs';
import { reserveShellWorkerCapture, completeShellWorkerCapture } from '../../../tools/ralph-external/lib/worker-shell-capture.mjs';
import { resolveWorkerInvocation } from '../../../src/serve/worker-invocation.js';
import { prepareLaunchWorkerScope } from '../../../tools/ralph-external/lib/worker-scope.mjs';
import * as roleLaunch from '../../../src/roles/launch.js';
import * as roleTools from '../../../src/roles/tool-hook.js';
import { withRoleScopeRecords } from '../../../src/roles/scope-records.js';
import { observeWrittenFile } from '../../../src/storage/written-files.js';
import { createCaptureFile, WorkerCaptureOwner } from '../../../tools/ralph-external/lib/worker-capture.mjs';
import { inspectWorkerPath } from '../../../src/serve/worker-invocation-paths.js';
import { publishExclusive } from '../../../src/storage/protected-files.js';
import { fingerprintScopePath, scopeSnapshotLimits } from '../../../src/serve/worker-scope-snapshot.mjs';

const roots: string[] = [], breakers: any[] = [], trees: string[] = [];
const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const breaker of breakers.splice(0)) breaker.destroy();
  for (const tree of trees.splice(0)) git(process.cwd(), ['worktree', 'remove', '--force', tree]);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('T-OG-09 pre-launch scope attribution', () => {
  it('launches with more than 4096 explicitly excluded ignored files and keeps other dirt in scope', async () => {
    const f = await fixture('reject');
    await writeFile(f.brief, '---\nallowedPaths: [README.md]\nruntimeExcludes: [dist/**, node_modules/**, record.json]\nscopePolicy: reject\n---\nOffline');
    await writeFile(path.join(f.cwd, '.gitignore'), 'dist/\nnode_modules/\n');
    await mkdir(path.join(f.cwd, 'dist'));
    await mkdir(path.join(f.cwd, 'node_modules'));
    for (let i = 0; i < 4097; i++) await writeFile(path.join(f.cwd, 'dist', String(i)), '');
    const large = path.join(f.cwd, 'node_modules/.large');
    await writeFile(large, ''); await truncate(large, scopeSnapshotLimits.bytes + 1);
    await writeFile(path.join(f.cwd, 'ordinary'), 'dirty');
    const plan = await resolveWorkerInvocation(f.snapshot, f.plan.request, f.drivers, f.request.now);
    await writeFile(f.invocationPath, JSON.stringify(plan));
    expect(await f.launch()).toMatchObject({ acceptableForIntegration: true, scopeViolations: [] });
    const { scope } = JSON.parse(await readFile(path.join(f.runDir, 'invocation.json'), 'utf8'));
    expect(scope.snapshot.ordinary.type).toBe('file');
    expect(Object.keys(scope.snapshot).some(name => /^(dist|node_modules)\//.test(name))).toBe(false);
    await writeFile(path.join(f.cwd, 'ordinary'), 'changed');
    expect(inspectWorkerScope(scope, f.cwd).acceptableForIntegration).toBe(false);
  });

  it('checks serialized size including the managed capture directory before publication', async () => {
    const f = await workerInvocationFixture({}, { roots, breakers });
    const owner = new WorkerCaptureOwner({ runDir: f.runDir, paths: {}, captures: {}, inspect: inspectWorkerPath, invocationId: 'test' });
    const publish = vi.fn();
    await expect(owner.writer(publish)(f.runDir, 'invocation.json', { data: 'x'.repeat(1048576 - 48) }, inspectWorkerPath))
      .rejects.toThrow('invocation record exceeds 1 MiB');
    expect(publish).not.toHaveBeenCalled();
  });

  it('releases the host manifest on a confirmed pre-spawn refusal while preserving the capture seal', async () => {
    const f = await workerInvocationFixture({}, { roots, breakers });
    const owner = new WorkerCaptureOwner({ runDir: f.runDir, paths: { final: f.final }, captures: {}, inspect: inspectWorkerPath, invocationId: 'test' });
    const hostRecordFile = `${f.final}.scope-records.jsonl`;
    await createCaptureFile(hostRecordFile, owner);
    const write = owner.writer(vi.fn());
    await write(f.runDir, 'invocation.json', { scope: { hostRecordFile } }, inspectWorkerPath);
    await write(f.runDir, 'exit.json', { descendants: 'not-started' }, inspectWorkerPath);
    await owner.finish();
    await expect(readFile(hostRecordFile)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(owner.result.captureSeal.files).toMatchObject([{ source: f.final, missing: true }]);
  });

  it('accepts untouched dirty tracked, untracked and ignored paths, including earlier launch files', async () => {
    const f = await fixture('reject');
    await writeFile(path.join(f.cwd, 'WORKSPACE.md'), 'operator edit');
    await writeFile(path.join(f.cwd, '.gitignore'), '.operator-ignored\n');
    await writeFile(path.join(f.cwd, '.operator-ignored'), 'operator ignored file');
    await writeFile(path.join(f.cwd, 'result.role-earlier.json'), 'earlier launch');
    const scope = captureWorkerScope(await readFile(f.brief), f.cwd)!;
    expect(scope.snapshot!['.operator-ignored']).toMatchObject({ type: 'file', digest: expect.stringMatching(/^sha256:/) });
    expect(inspectWorkerScope(scope, f.cwd)).toMatchObject({ acceptableForIntegration: true, scopeViolations: [] });
    await writeFile(path.join(f.cwd, 'WORKSPACE.md'), 'worker edit');
    expect(inspectWorkerScope(scope, f.cwd).scopeViolations).toEqual([{ path: 'WORKSPACE.md', reason: 'outside-allowed-paths' }]);
  });

  it.each(['restore', 'mode', 'type', 'delete', 'ignored-edit', 'new-ignored'])('judges worker %s changes against the scope', async kind => {
    const f = await fixture('reject');
    const original = await readFile(path.join(f.cwd, 'WORKSPACE.md'));
    await writeFile(path.join(f.cwd, 'WORKSPACE.md'), 'operator edit');
    await writeFile(path.join(f.cwd, '.gitignore'), '.operator-ignored\n.new-ignored\n');
    await writeFile(path.join(f.cwd, '.operator-ignored'), 'operator ignored file');
    const scope = captureWorkerScope(await readFile(f.brief), f.cwd)!;
    const target = path.join(f.cwd, 'WORKSPACE.md');
    if (kind === 'restore') await writeFile(target, original);
    if (kind === 'mode') await chmod(target, 0o755);
    if (kind === 'type') { await unlink(target); await symlink('README.md', target); }
    if (kind === 'delete') await unlink(target);
    if (kind === 'ignored-edit') await writeFile(path.join(f.cwd, '.operator-ignored'), 'worker edit');
    if (kind === 'new-ignored') await writeFile(path.join(f.cwd, '.new-ignored'), 'worker created');
    expect(inspectWorkerScope(scope, f.cwd)).toMatchObject({ acceptableForIntegration: false,
      scopeViolations: [{ path: kind === 'new-ignored' ? '.new-ignored' : kind === 'ignored-edit' ? '.operator-ignored' : 'WORKSPACE.md', reason: 'outside-allowed-paths' }] });
  });

  it('hashes symlink text without following leaf or replaced ancestor links', async () => {
    const f = await fixture('reject');
    await symlink('/unavailable-target', path.join(f.cwd, 'operator-link'));
    await mkdir(path.join(f.cwd, 'operator-dir'));
    await writeFile(path.join(f.cwd, 'operator-dir/file'), 'before');
    const scope = captureWorkerScope(await readFile(f.brief), f.cwd)!;
    expect(scope.snapshot!['operator-link'].type).toBe('symlink');
    expect(inspectWorkerScope(scope, f.cwd).acceptableForIntegration).toBe(true);
    await unlink(path.join(f.cwd, 'operator-dir/file'));
    await rm(path.join(f.cwd, 'operator-dir'), { recursive: true });
    await symlink(f.root, path.join(f.cwd, 'operator-dir'));
    expect(inspectWorkerScope(scope, f.cwd)).toMatchObject({ acceptableForIntegration: false,
      scopeViolations: expect.arrayContaining([expect.objectContaining({ path: 'operator-dir/file' })]) });
  });

  it('retains pre-existing deletions and detects their recreation', async () => {
    const f = await fixture('reject');
    const file = path.join(f.cwd, 'WORKSPACE.md'); await unlink(file);
    const scope = captureWorkerScope(await readFile(f.brief), f.cwd)!;
    expect(scope.snapshot!['WORKSPACE.md'].type).toBe('missing');
    expect(inspectWorkerScope(scope, f.cwd).acceptableForIntegration).toBe(true);
    await writeFile(file, 'worker recreated');
    expect(inspectWorkerScope(scope, f.cwd).scopeViolations).toEqual([{ path: 'WORKSPACE.md', reason: 'outside-allowed-paths' }]);
  });

  it('fingerprints directory contents and link text without reading a linked directory', async () => {
    const f = await fixture('reject');
    await mkdir(path.join(f.cwd, 'operator-dir'));
    await symlink('/unavailable-directory', path.join(f.cwd, 'operator-dir/link'));
    await writeFile(path.join(f.cwd, 'operator-dir/file'), 'before');
    const before = fingerprintScopePath(f.cwd, 'operator-dir');
    await writeFile(path.join(f.cwd, 'operator-dir/file'), 'after');
    expect(fingerprintScopePath(f.cwd, 'operator-dir')).toMatchObject({ type: 'directory', mode: before.mode });
    expect(fingerprintScopePath(f.cwd, 'operator-dir').digest).not.toBe(before.digest);
    const limit = scopeSnapshotLimits.files;
    try {
      scopeSnapshotLimits.files = 2;
      expect(() => fingerprintScopePath(f.cwd, 'operator-dir')).toThrow('Worker scope snapshot file count limit exceeded');
    } finally { scopeSnapshotLimits.files = limit; }
  });

  it.each(['files', 'bytes', 'metadataBytes'])('fails closed when the snapshot %s bound is exceeded', async dimension => {
    const f = await fixture('warn');
    await writeFile(path.join(f.cwd, 'operator-file'), 'operator edit');
    const original = scopeSnapshotLimits[dimension as keyof typeof scopeSnapshotLimits];
    try {
      scopeSnapshotLimits[dimension as keyof typeof scopeSnapshotLimits] = 1;
      if (dimension === 'files') await writeFile(path.join(f.cwd, 'operator-file-2'), 'second');
      const scope = captureWorkerScope(await readFile(f.brief), f.cwd)!;
      expect(inspectWorkerScope(scope, f.cwd)).toMatchObject({ acceptableForIntegration: false,
        scopeCheckError: expect.stringMatching(/Worker scope snapshot .* limit exceeded/) });
    } finally { scopeSnapshotLimits[dimension as keyof typeof scopeSnapshotLimits] = original; }
  });

  it('rejects a sparse file above the content bound before reading it', async () => {
    const f = await fixture('reject');
    const file = path.join(f.cwd, 'large-file'); await writeFile(file, '');
    await truncate(file, scopeSnapshotLimits.bytes + 1);
    expect(captureWorkerScope(await readFile(f.brief), f.cwd)).toMatchObject({ scopeCheckError: 'Worker scope snapshot content bytes limit exceeded' });
  });

  it('accepts exact launch settings, last-message, relocated audit and written receipt files, with no sibling grants', async () => {
    vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
    const f = await fixture('reject');
    const final = path.join(f.cwd, 'result.json'), settings = `${final}.role-current.json`;
    const audit = path.join(f.cwd, 'host-log/activity.log'), receipts = path.join(f.cwd, 'host-receipts');
    await mkdir(path.dirname(audit)); await mkdir(receipts);
    await writeFile(audit, ''); await writeFile(settings, 'host settings');
    vi.spyOn(roleLaunch, 'readRoleHookSettings').mockResolvedValue({ settingsPath: settings } as any);
    vi.spyOn(roleTools, 'prepareWorkerRoleAudit').mockResolvedValue(audit);
    vi.spyOn(roleTools, 'prepareWorkerRoleReceiptPaths').mockResolvedValue([receipts]);
    const paths = { final, lastMessage: `${final}.last-message`, stdout: path.join(f.root, 'stdout'), stderr: path.join(f.root, 'stderr') };
    const owner = new WorkerCaptureOwner({ runDir: f.runDir, paths, captures: {}, inspect: inspectWorkerPath, invocationId: 'test' });
    const scope = await prepareLaunchWorkerScope(await readFile(f.brief), { ...f.plan.invocation, accessRole: {}, finalPath: final }, paths, f.runDir, owner);
    expect(scope.runtimeFiles).toEqual(expect.arrayContaining(['result.json.role-current.json', 'result.json.last-message', 'host-log/activity.log']));
    await writeFile(audit, 'host appended'); await writeFile(`${final}.last-message`, 'host final');
    const receipt = path.join(receipts, 'this-launch.json');
    await withRoleScopeRecords(final, () => publishExclusive(receipts, receipt, '{}', 'receipt'));
    expect(inspectWorkerScope(scope, f.cwd)).toMatchObject({ acceptableForIntegration: true, scopeViolations: [] });
    expect(scope.runtimeFiles).not.toContain('host-log'); expect(scope.runtimeFiles).not.toContain('host-receipts');
    for (const file of ['host-log/extra', 'host-receipts/extra', 'result.json.role-other.json']) {
      await writeFile(path.join(f.cwd, file), 'worker');
    }
    expect(inspectWorkerScope(scope, f.cwd).scopeViolations.map((value: any) => value.path))
      .toEqual(['host-log/extra', 'host-receipts/extra', 'result.json.role-other.json']);
    await unlink(`${final}.last-message`); await mkdir(`${final}.last-message`);
    await writeFile(`${final}.last-message/extra`, 'worker');
    expect(inspectWorkerScope(scope, f.cwd).scopeViolations).toContainEqual({ path: 'result.json.last-message/extra', reason: 'outside-allowed-paths' });
    await writeFile(scope.hostRecordFile, JSON.stringify(receipts) + '\n');
    expect(inspectWorkerScope({ ...scope, scopePolicy: 'warn' }, f.cwd)).toMatchObject({ acceptableForIntegration: false,
      scopeCheckError: 'Invalid worker scope host receipt path' });
    await owner.writer(vi.fn())(f.runDir, 'invocation.json', { scope }, inspectWorkerPath);
    await owner.releaseUnstarted();
    await expect(readFile(scope.hostRecordFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('records canonical receipts only once across hooks through a symlinked artifact root, skipping pending writes', async () => {
    const f = await fixture('reject');
    const root = path.join(f.cwd, 'receipts'), alias = path.join(f.cwd, 'artifact-link');
    await mkdir(root); await symlink(root, alias);
    const final = path.join(f.root, 'result'), hostRecordFile = `${final}.scope-records.jsonl`;
    await writeFile(hostRecordFile, '', { mode: 0o600 });
    const scope = { ...captureWorkerScope(await readFile(f.brief), f.cwd)!, hostRecordFile, hostReceiptRoots: [root] };
    const receipt = path.join(root, 'writer.jsonl');
    for (const dir of [alias, root, alias]) {
      await withRoleScopeRecords(final, async () => {
        const pending = path.join(dir, 'writer.pending');
        await writeFile(pending, 'transient'); await observeWrittenFile(pending); await unlink(pending);
        await writeFile(path.join(dir, 'writer.jsonl'), 'durable'); await observeWrittenFile(path.join(dir, 'writer.jsonl'));
      });
    }
    expect(await readFile(hostRecordFile, 'utf8')).toBe(JSON.stringify(receipt) + '\n');
    expect(inspectWorkerScope(scope, f.cwd)).toMatchObject({ acceptableForIntegration: true, scopeViolations: [] });
    await writeFile(path.join(root, 'writer.pending'), 'unexpected');
    expect(inspectWorkerScope(scope, f.cwd).scopeViolations).toEqual([{ path: 'receipts/writer.pending', reason: 'outside-allowed-paths' }]);
  });
});

async function fixture(policy = 'warn', effect?: string) {
  const f = await workerInvocationFixture({}, { roots, breakers });
  await rm(f.cwd, { recursive: true });
  git(process.cwd(), ['worktree', 'add', '--quiet', '--detach', f.cwd, 'origin/main']); trees.push(f.cwd);
  await writeFile(f.brief, `---\nallowedPaths: [README.md]\nforbiddenPaths: [private/**]\nscopePolicy: ${policy}\nruntimeExcludes: [record.json]\n---\nSynthetic bounded task ${f.root}`);
  if (effect) {
    const effects: Record<string, string> = {
      tracked: "writeFileSync('WORKSPACE.md', 'changed');",
      untracked: "writeFileSync('extra file.txt', 'extra');",
      ignored: "writeFileSync('.gitignore', '.ignored-extra'); writeFileSync('.ignored-extra', 'ignored');",
      rename: "renameSync('README.md', 'moved.md');",
      'staged-rename': "renameSync('README.md', 'moved.md'); execFileSync('git', ['add', '--', 'README.md', 'moved.md'], { timeout: 30000, killSignal: 'SIGKILL' });",
      delete: "unlinkSync('WORKSPACE.md');",
      'scope-scan-error': "renameSync('.git', '.git-scope-hidden');",
      reject: "writeFileSync('extra.txt', 'preserved');",
    };
    const wrapper = path.join(f.root, 'scope-worker.mjs');
    await writeFile(wrapper, `import { writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
${effects[effect]}
for (const directory of ['.handoff', '.aiwg/effects']) {
  mkdirSync(directory, { recursive: true }); writeFileSync(directory + '/runtime', 'runtime'); writeFileSync(directory + '/.hidden', 'runtime');
}
await import(${JSON.stringify(pathToFileURL(path.resolve('test/fixtures/ralph-worker-cli.mjs')).href)});
`);
    const build = f.drivers.codex.buildInvocation;
    f.drivers.codex.buildInvocation = async (input: any) => {
      const invocation = await build(input); invocation.argv[1] = wrapper; return invocation;
    };
  }
  const plan = await resolveWorkerInvocation(f.snapshot, f.plan.request, f.drivers, f.request.now);
  expect(plan.invocation).toBeDefined();
  await writeFile(f.invocationPath, JSON.stringify(plan));
  return { ...f, plan };
}

describe.each([false, true])('T-OG-09 brief scope at the worker result boundary (recovery=%s)', recovery => {
  it.each(['tracked', 'untracked', 'ignored', 'rename', 'staged-rename', 'delete'])('records %s violations in exit and final evidence', async kind => {
    const f = await fixture('warn', kind);
    const target = kind === 'tracked' || kind === 'delete' ? 'WORKSPACE.md'
      : kind === 'ignored' ? '.ignored-extra' : kind === 'untracked' ? 'extra file.txt' : 'moved.md';
    const result = await f.launch(recovery ? {} : { scopedBreaker: null });
    expect(result.scopeViolations).toEqual(expect.arrayContaining([expect.objectContaining({ path: target })]));
    expect(result.scopeViolations.some((entry: any) => entry.path.startsWith('.handoff/') || entry.path.startsWith('.aiwg/effects/'))).toBe(false);
    const exit = JSON.parse(await readFile(path.join(f.runDir, 'exit.json'), 'utf8'));
    const final = JSON.parse(await readFile(path.join(f.runDir, 'final-evidence.json'), 'utf8'));
    expect(exit.scopeViolations).toEqual(result.scopeViolations);
    expect(final.scopeViolations).toEqual(result.scopeViolations);
    expect(result.acceptableForIntegration).toBe(true);
  });

  it('makes reject findings unacceptable while retaining worker bytes', async () => {
    const f = await fixture('reject', 'reject');
    const result = await f.launch(recovery ? {} : { scopedBreaker: null });
    expect(result.acceptableForIntegration).toBe(false);
    expect(result.errorCode).toBe('WORKER_SCOPE_REJECTED');
    const record = JSON.parse(await readFile(path.join(f.runDir, 'invocation.json'), 'utf8'));
    await expect(requireWorkerScope(record)).rejects.toMatchObject({ code: 'WORKER_SCOPE_REJECTED' });
    await expect(requireWorkerScope(record, true)).resolves.toMatchObject({ scopeAcceptedByOperator: true });
    expect(await readFile(path.join(f.cwd, 'extra.txt'), 'utf8')).toBe('preserved');
    await unlink(path.join(f.cwd, 'extra.txt'));
    await expect(requireWorkerScope(record, false, result)).rejects.toMatchObject({ code: 'WORKER_SCOPE_REJECTED' });
    await expect(requireWorkerScope(record, true, result)).resolves.toMatchObject({ scopeAcceptedByOperator: true,
      scopeViolations: [expect.objectContaining({ path: 'extra.txt' })] });
  });
});

describe('T-OG-01 optional scope parsing and failures', () => {
  it('parses explicit operator scope acceptance on the existing verification command', () => {
    expect(parseWorkerVerificationArgs(['--verify-worker', '--run-dir', '/tmp/synthetic-run', '--check',
      JSON.stringify({ id: 'trusted', command: process.execPath }), '--accept-scope-violations']))
      .toMatchObject({ acceptScopeViolations: true });
  });
  it('keeps prose and unrelated metadata unscoped', () => {
    expect(readWorkerScope('allowedPaths: [src/**]')).toBeNull();
    expect(readWorkerScope('---\nname: unrelated\n---\nTask')).toBeNull();
    expect(readWorkerScope('---\nname: [\n---\nTask')).toBeNull();
  });
  it.each(['allowedPaths: null', 'allowedPaths: ../escape', 'allowedPaths: [/absolute]',
    'allowedPaths: [../escape]', 'allowedPaths: ["!negated"]', 'allowedPaths: ["./relative"]',
    'allowedPaths: [42]', 'scopePolicy: reject', 'allowedPaths: []\nscopePolicy: invalid',
    'allowedPaths: []\nallowedPaths: ["**"]', 'allowedPaths: []\nforbiddenPaths: null'])('refuses malformed scope: %s', content => {
    expect(() => readWorkerScope(`---\n${content}\n---\nTask`)).toThrow();
  });
  it('uses warn by default and accepts bounded glob syntax', () => {
    expect(readWorkerScope('---\nallowedPaths: ["src/**", "test/*.{ts,mjs}"]\n---\nTask'))
      .toMatchObject({ scopePolicy: 'warn', forbiddenPaths: [], runtimeExcludes: [] });
  });
  it('reports Git scan errors and fails reject closed', () => {
    expect(inspectWorkerScope({ scopePolicy: 'reject', baseRevision: 'missing' } as any, '/unavailable'))
      .toMatchObject({ acceptableForIntegration: false, scopeCheckError: 'Missing scope base revision' });
  });
  it('refuses a scoped non-Git workspace before spawning', () => {
    expect(() => captureWorkerScope('---\nallowedPaths: []\n---\nTask', '/tmp')).toThrow();
  });
  it('keeps allowed changes, forbidden precedence, literal outputs and both rename sides distinct', async () => {
    const f = await fixture();
    const runtime = path.join(f.cwd, 'output[1]');
    const scope = captureWorkerScope(await readFile(f.brief), f.cwd, [runtime])!;
    await writeFile(path.join(f.cwd, 'README.md'), 'allowed');
    await writeFile(runtime, 'runtime');
    expect(inspectWorkerScope(scope, f.cwd).scopeViolations).toEqual([]);
    const sibling = `${runtime}-extra`;
    await writeFile(sibling, 'outside');
    expect(inspectWorkerScope(scope, f.cwd).scopeViolations)
      .toEqual([{ path: 'output[1]-extra', reason: 'outside-allowed-paths' }]);
    await unlink(sibling);
    await mkdir(path.join(f.cwd, 'private'));
    await writeFile(path.join(f.cwd, 'private/secret'), 'forbidden');
    expect(inspectWorkerScope({ ...scope, allowedPaths: ['**'] }, f.cwd).scopeViolations)
      .toEqual([{ path: 'private/secret', reason: 'forbidden-path' }]);
    await rename(path.join(f.cwd, 'README.md'), path.join(f.cwd, 'moved.md'));
    expect(inspectWorkerScope({ ...scope, allowedPaths: ['moved.md', 'private/**'] }, f.cwd).scopeViolations)
      .toContainEqual({ path: 'README.md', reason: 'outside-allowed-paths' });
    expect(inspectWorkerScope({ ...scope, baseRevision: 'a'.repeat(40) }, f.cwd))
      .toMatchObject({ acceptableForIntegration: true, scopeCheckError: 'Worker scope Git inspection failed' });
  });
  it('rejects malformed scope during resolution' , async () => {
    const f = await workerInvocationFixture({}, { roots, breakers });
    await writeFile(f.brief, '---\nallowedPaths: [/escape]\n---\nTask');
    const result = await resolveWorkerInvocation(f.snapshot, f.plan.request, f.drivers, f.request.now);
    expect(result.status).toBe('blocked');
    expect(result.invocation).toBeUndefined();
  });
  it.each(['warn', 'reject'])('retains %s Git inspection failures in final evidence', async policy => {
    const f = await fixture(policy, 'scope-scan-error');
    let result: any;
    try { result = await f.launch({ scopedBreaker: null }); }
    finally { await rename(path.join(f.cwd, '.git-scope-hidden'), path.join(f.cwd, '.git')); }
    expect(result).toMatchObject({ scopeCheckError: 'Worker scope Git inspection failed',
      acceptableForIntegration: policy === 'warn' });
    const evidence = JSON.parse(await readFile(path.join(f.runDir, 'final-evidence.json'), 'utf8'));
    expect(evidence.scopeCheckError).toBe(result.scopeCheckError);
    const record = JSON.parse(await readFile(path.join(f.runDir, 'invocation.json'), 'utf8'));
    await expect(requireWorkerScope(record, true, result)).resolves.toMatchObject({ scopeCheckError: result.scopeCheckError });
    if (policy === 'reject') await expect(requireWorkerScope(record, false, result))
      .rejects.toMatchObject({ code: 'WORKER_SCOPE_REJECTED' });
  });
  it('raw shell completion reports reject findings without validating worker claims', async () => {
    const f = await fixture('reject');
    const text = await readFile(f.brief);
    const invocation = { ...f.plan.invocation, cwd: f.cwd, briefPath: f.brief,
      briefDigest: `sha256:${createHash('sha256').update(text).digest('hex')}` };
    const binding = { request: f.plan.request, invocation, paths: { final: f.final,
      stdout: path.join(f.root, 'stdout'), stderr: path.join(f.root, 'stderr') } };
    await reserveShellWorkerCapture(binding);
    await writeFile(path.join(f.cwd, 'extra.txt'), 'outside');
    expect(await completeShellWorkerCapture(binding, 0)).toBe(1);
    const key = createHash('sha256').update(JSON.stringify([f.plan.request.role, f.plan.request.task, f.cwd])).digest('hex');
    const evidence = JSON.parse(await readFile(path.join(f.root, `.shell-${key}`, 'final-evidence.json'), 'utf8'));
    expect(evidence).toMatchObject({ verified: false, acceptableForIntegration: false,
      scopeViolations: [expect.objectContaining({ path: 'extra.txt' })] });
  });
});
