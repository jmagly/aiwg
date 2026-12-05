// Offline result-boundary scope regressions using the existing fake worker.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir, rename, unlink } from 'node:fs/promises';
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

const roots: string[] = [], breakers: any[] = [], trees: string[] = [];
const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const breaker of breakers.splice(0)) breaker.destroy();
  for (const tree of trees.splice(0)) git(process.cwd(), ['worktree', 'remove', '--force', tree]);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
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
