// Launch-time refusal and launcher-owned digest evidence, independent of worker output.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { checkWorkerAuthorization } from '../../../src/serve/worker-authorization.js';
import { parseWorkerCommandArgs } from '../../../src/serve/worker-command-request.js';
import { reserveShellWorkerCapture, completeShellWorkerCapture } from '../../../tools/ralph-external/lib/worker-shell-capture.mjs';
import { bundleFixture } from '../../fixtures/effects/build-bundle-fixtures.js';
import { rm } from '../../helpers/worker-capture-cleanup.mjs';
import { parseWorkerLaunchArgs } from '../../../tools/ralph-external/lib/worker-launch-cli.mjs';
import { validateWorkerLaunchAuthorization, workerAuthorizationEvidence } from '../../../tools/ralph-external/lib/worker-authorization.mjs';
import { WorkerCaptureOwner } from '../../../tools/ralph-external/lib/worker-capture.mjs';
import { workerInvocationFixture } from '../../fixtures/worker-single-invocation.js';
import { resolveWorkerInvocation, revalidateWorkerInvocationPlan } from '../../../src/serve/worker-invocation.js';
import type { ScopedFailureBreaker } from '../../../tools/ralph-external/lib/consecutive-failure-circuit-breaker.mjs';

const dirs: string[] = [];
const breakers: ScopedFailureBreaker[] = [];
afterEach(async () => { vi.unstubAllEnvs(); vi.useRealTimers(); for (const breaker of breakers.splice(0)) breaker.destroy(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function fixture() {
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-09-24T10:00:02Z'));
  const dir = await mkdtemp(join(tmpdir(), 'worker-auth-')); dirs.push(dir);
  const b = (await bundleFixture()); const bundle = join(dir, 'bundle.json'), root = join(dir, 'root.json');
  await writeFile(bundle, JSON.stringify(b)); await writeFile(root, JSON.stringify(b.trustRoot));
  return { dir, b, input: { authorizationBundle: bundle, authorizationTrustRoot: root } };
}

const workerArgs = ['--role', 'coding', '--task', 'implementation', '--group', 'workers', '--brief', '/brief', '--workdir', '/work', '--final-output', '/final'];

it('marks only explicit review requests and rejects duplicate --review flags', () => {
  expect(parseWorkerCommandArgs(workerArgs)).not.toHaveProperty('reviewTask');
  expect(parseWorkerCommandArgs(['--review', ...workerArgs])).toMatchObject({ reviewTask: true, task: 'implementation' });
  expect(() => parseWorkerCommandArgs(['--review', ...workerArgs, '--review'])).toThrow('Duplicate --review');
});

it('parses explicit bundle/root flags and refuses missing values without prompting', () => {
  expect(parseWorkerCommandArgs([...workerArgs, '--authorization-bundle', '/bundle', '--authorization-trust-root', '/root']))
    .toMatchObject({ authorizationBundle: '/bundle', authorizationTrustRoot: '/root' });
  expect(() => parseWorkerCommandArgs([...workerArgs, '--authorization-bundle'])).toThrow('requires a value');
  expect(parseWorkerLaunchArgs(['--launch-worker', '--invocation', '/plan', '--run-dir', '/run',
    '--authorization-bundle', '/bundle', '--authorization-trust-root', '/root']))
    .toMatchObject({ authorizationBundle: '/bundle', authorizationTrustRoot: '/root' });
});

it('checks one-shot launcher flags and binds the verified digest into launcher-owned exit records', async () => {
  const f = await fixture(); const options = { ...f.input };
  await validateWorkerLaunchAuthorization(options, {}, new Date().toISOString());
  const evidence = workerAuthorizationEvidence(options, {});
  expect(evidence.authorizationBundleDigest).toMatch(/^sha256:/);
  const resolved = { authorization: await checkWorkerAuthorization(f.input) };
  const savedOptions = {};
  await validateWorkerLaunchAuthorization(savedOptions, resolved, new Date().toISOString());
  expect(workerAuthorizationEvidence(savedOptions, resolved)).toEqual(evidence);
  const owner = new WorkerCaptureOwner({ runDir: join(f.dir, 'run'), paths: {}, captures: {}, inspect: async () => true, invocationId: 'synthetic' });
  const writer = owner.writer(async () => {});
  await writer(f.dir, 'invocation.json', evidence, async () => true);
  const exit: Record<string, unknown> = { exitCode: 0 };
  await writer(f.dir, 'exit.json', exit, async () => true);
  expect(exit.authorizationBundleDigest).toBe(evidence.authorizationBundleDigest);
  await rm(f.input.authorizationBundle);
  await expect(validateWorkerLaunchAuthorization(options, {}, new Date().toISOString())).rejects.toMatchObject({ code: 'ENOENT' });
});

it('fails closed on missing pins, deleted bundles and changed bundle digests', async () => {
  const f = await fixture();
  const verified = await checkWorkerAuthorization(f.input);
  expect(verified?.bundleDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
  for (const input of [
    { authorizationBundle: f.input.authorizationBundle }, { authorizationTrustRoot: f.input.authorizationTrustRoot },
    { ...f.input, authorizationBundle: 'relative.json' }, { ...f.input, authorizationTrustRoot: 'relative.json' },
  ]) await expect(checkWorkerAuthorization(input)).rejects.toThrow('requires absolute');
  await expect(checkWorkerAuthorization({}, { ...verified!, bundlePath: join(f.dir, 'missing') })).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(checkWorkerAuthorization(f.input, { ...verified!, bundleDigest: `sha256:${'0'.repeat(64)}` })).rejects.toThrow('BUNDLE_DIGEST_MISMATCH');
});

it('pins real proof evidence in resolution and revalidates the saved invocation', async () => {
  const f = await workerInvocationFixture({}, { roots: dirs, breakers });
  const at = f.request.now!;
  const b = (await bundleFixture('standard', new Date(Date.parse(at) - 2000).toISOString()));
  const bundle = join(f.root, 'authorization.json'), root = join(f.root, 'root.json');
  await writeFile(bundle, JSON.stringify(b)); await writeFile(root, JSON.stringify(b.trustRoot));
  const request = { ...f.plan.request!, authorizationBundle: bundle, authorizationTrustRoot: root };
  const plan = await resolveWorkerInvocation(f.snapshot, request, f.drivers, at);
  expect(plan.invocation, JSON.stringify(plan.diagnostics)).toBeDefined();
  expect(plan.invocation!.authorization).toMatchObject({ bundlePath: bundle, trustRootPath: root });
  const checked = await revalidateWorkerInvocationPlan(plan, f.snapshot, f.drivers, at);
  expect(checked.authorization?.bundleDigest).toBe(plan.invocation!.authorization!.bundleDigest);
  expect(checked.shellCommand).toContain('authorization');
  await writeFile(f.invocationPath, JSON.stringify(plan));
  const result = await f.launch();
  expect(result.authorizationBundleDigest).toBe(checked.authorization!.bundleDigest);
});

it.each(['administrative', 'break-glass'] as const)('preserves the %s tier execution fail-safe', async tier => {
  const f = await fixture(); const b = (await bundleFixture(tier));
  await writeFile(f.input.authorizationBundle, JSON.stringify(b));
  await writeFile(f.input.authorizationTrustRoot, JSON.stringify(b.trustRoot));
  await expect(checkWorkerAuthorization(f.input)).rejects.toThrow('TIER_REQUIRES_EXPLICIT_REVIEW');
});

it('refuses a tampered bundle before shell reservation and records a verified digest in shell results', async () => {
  const f = await fixture(); const authorization = (await checkWorkerAuthorization(f.input))!;
  const briefPath = join(f.dir, 'brief'); await writeFile(briefPath, 'synthetic task');
  const binding = { request: { role: 'coding', task: 'implementation', group: 'workers', workdir: f.dir },
    invocation: { authorization, cwd: f.dir, briefPath, stdin: 'brief-text', selected: { group: 'workers' },
      briefDigest: `sha256:${createHash('sha256').update('synthetic task').digest('hex')}` },
    paths: { final: join(f.dir, 'final.json'), stdout: join(f.dir, 'stdout'), stderr: join(f.dir, 'stderr') } };
  f.b.inclusion.segments[0].lines[0].envelope.signatures[0].sig = Buffer.alloc(64).toString('base64');
  await writeFile(f.input.authorizationBundle, JSON.stringify(f.b));
  await expect(reserveShellWorkerCapture(binding)).rejects.toThrow('Worker authorization refused');
  expect((await readdir(f.dir)).some(name => name.endsWith('.launch-owner'))).toBe(false);
  await writeFile(f.input.authorizationBundle, JSON.stringify((await bundleFixture())));
  await reserveShellWorkerCapture(binding);
  await completeShellWorkerCapture(binding, 0);
  const run = (await readdir(f.dir)).find(name => name.startsWith('.shell-'))!;
  const evidence = JSON.parse(await readFile(join(f.dir, run, 'final-evidence.json'), 'utf8'));
  expect(evidence.authorizationBundleDigest).toBe(authorization.bundleDigest);
});

it('refuses a cryptographically valid v2 bundle in TS and the local mjs launcher until host activation', async () => {
  const f = await fixture();
  const { strictBundleFixture } = await import('../../fixtures/effects/strict-approval.js');
  const b = await strictBundleFixture(f.dir);
  await writeFile(f.input.authorizationBundle, JSON.stringify(b));
  await writeFile(f.input.authorizationTrustRoot, JSON.stringify(b.trustRoot));
  await expect(checkWorkerAuthorization(f.input)).rejects.toThrow('HOST_STRICT_APPROVAL_NOT_ACTIVE');
  await expect(validateWorkerLaunchAuthorization(f.input, {}, new Date().toISOString())).rejects.toThrow('HOST_STRICT_APPROVAL_NOT_ACTIVE');
});
