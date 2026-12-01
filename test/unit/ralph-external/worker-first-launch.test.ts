// Offline first-run resolve/launch regressions using the existing fake worker.
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { workerInvocationFixture } from '../../fixtures/worker-single-invocation.js';
import { rm } from '../../helpers/worker-capture-cleanup.mjs';
import { createModelsHandler } from '../../../src/cli/handlers/models.js';
import { revalidateWorkerInvocationPlan } from '../../../src/serve/worker-invocation.js';
import { ScopedFailureBreaker } from '../../../tools/ralph-external/lib/consecutive-failure-circuit-breaker.mjs';

const roots: string[] = [], breakers: ScopedFailureBreaker[] = [];
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const breaker of breakers.splice(0)) breaker.destroy();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const fixture = () => workerInvocationFixture({ waitForIdentity: true }, { roots, breakers });

it('T-OG-04 #4618 resolves first-run context records before saving the plan, then launches once', async () => {
  const f = await fixture();
  const configPath = path.join(f.cwd, '.aiwg/aiwg.config');
  await mkdir(path.dirname(configPath));
  await writeFile(configPath, JSON.stringify(f.snapshot.config));
  let prepared = false;
  const ensureContext = vi.fn(async () => {
    if (prepared) return false;
    prepared = true;
    // The launch-time bootstrap writes these records AND deployment inventory
    // into aiwg.config. Only that config is a resolver digest input.
    await mkdir(path.join(f.cwd, '.aiwg/receipts/providers'), { recursive: true });
    for (const name of ['installation.json', '.aiwg-manifest.json', 'receipts/providers/codex.project.evidence.json']) {
      await writeFile(path.join(f.cwd, '.aiwg', name), JSON.stringify({ fixture: 'first-deploy' }));
    }
    const config = structuredClone(f.snapshot.config);
    config.installed = { all: { version: 'fixture', installedAt: f.request.now!, deployedTo: { codex: {} } } } as any;
    await writeFile(configPath, JSON.stringify(config));
    return true;
  });
  const load = async () => ({ snapshot: { ...f.snapshot, config: JSON.parse(await readFile(configPath, 'utf8')) }, drivers: f.drivers });
  const handler = createModelsHandler({ load, now: () => f.request.now!, ensureContext } as any);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const args = ['resolve', '--role=coding', '--task=implementation', '--group=workers', `--brief=${f.brief}`,
    `--workdir=${f.cwd}`, `--final-output=${f.final}`, '--format=json'];
  const resolved = await handler.execute({ cwd: f.cwd, frameworkRoot: process.cwd(), args, rawArgs: ['models', ...args] });
  const plan = JSON.parse(String(log.mock.calls.at(-1)?.[0])); log.mockRestore();
  expect(resolved.exitCode, JSON.stringify(plan)).toBe(0);
  await writeFile(f.invocationPath, JSON.stringify(plan));
  const result = await f.launch({ loadInputs: load, ensureWorkerContext: {
    mapCli: async () => ({ provider: 'codex' }),
    ensureFn: async () => ({ ensured: await ensureContext(), providers: ['codex'], skippedBridges: [] }),
  } });
  expect(result.termination).toBe('confirmed');
  expect(result.exitCode).toBe(0);
  expect(ensureContext).toHaveBeenCalledTimes(2);
  expect(plan.digests.configDigest).not.toBe(f.plan.digests.configDigest);
});

it.each([true, false])('T-OG-15 #4619 refuses revalidation then retries the same run-dir (recovery %s)', async gated => {
  const f = await fixture(), launch = vi.fn();
  let loads = 0;
  await expect(f.launch({ ...(gated ? {} : { scopedBreaker: null }), launchIsolated: launch, loadInputs: async () => {
    const snapshot = structuredClone(f.snapshot);
    if (++loads === 2) snapshot.config.parallelism!.worker_dispatch = false;
    return { snapshot, drivers: f.drivers };
  } })).rejects.toMatchObject({ code: 'OG_PIN_MISMATCH' });
  expect(launch).not.toHaveBeenCalled();
  await expect(lstat(path.join(f.root, '.captures-run'))).rejects.toMatchObject({ code: 'ENOENT' });
  await rm(f.runDir, { recursive: true, force: true });
  expect((await f.launch(gated ? {} : { scopedBreaker: null })).exitCode).toBe(0);
});

it('T-OG-15 #4619 names an existing capture directory with a typed new-run-dir remedy', async () => {
  const f = await fixture(), launch = vi.fn();
  const directory = path.join(f.root, '.captures-run');
  await mkdir(directory, { mode: 0o500 });
  await expect(f.launch({ launchIsolated: launch })).rejects.toMatchObject({
    name: 'WorkerPolicyError', code: 'OG_CONFIG_REFERENCE',
    message: expect.stringContaining(`${directory}`),
  });
  await expect(f.launch({ launchIsolated: launch })).rejects.toThrow(/use a new --run-dir/);
  expect(launch).not.toHaveBeenCalled();
});

it('T-OG-04 #4618 names configDigest for genuine config drift', async () => {
  const f = await fixture();
  f.snapshot.config.parallelism!.max_parallel_subagents = 3;
  await expect(revalidateWorkerInvocationPlan(f.plan, f.snapshot, f.drivers, f.request.now))
    .rejects.toMatchObject({ code: 'OG_PIN_MISMATCH', message: expect.stringContaining('configDigest') });
});

it.each(['missing', 'replacement'])('T-OG-15 releases unstarted claims while preserving %s output state', async state => {
  const { unlink } = await import('node:fs/promises');
  const f = await fixture(); let loads = 0;
  await expect(f.launch({ loadInputs: async () => {
    const snapshot = structuredClone(f.snapshot);
    if (++loads === 2) {
      await unlink(f.final);
      if (state === 'replacement') await writeFile(f.final, 'replacement stays untouched');
      snapshot.config.parallelism!.worker_dispatch = false;
    }
    return { snapshot, drivers: f.drivers };
  } })).rejects.toMatchObject({ code: 'OG_PIN_MISMATCH' });
  await expect(lstat(path.join(f.root, '.captures-run'))).rejects.toMatchObject({ code: 'ENOENT' });
  if (state === 'replacement') expect(await readFile(f.final, 'utf8')).toBe('replacement stays untouched');
  else await expect(lstat(f.final)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('T-OG-15 maps an exclusive-create collision after preflight to a typed refusal', async () => {
  const { WorkerCaptureOwner } = await import('../../../tools/ralph-external/lib/worker-capture.mjs');
  const f = await fixture();
  const owner = new WorkerCaptureOwner({ runDir: f.runDir, paths: {}, captures: {}, inspect: vi.fn(), invocationId: 'synthetic' });
  await mkdir(path.join(f.root, '.captures-run'));
  await expect(owner.writer(vi.fn())(f.runDir, 'invocation.json', {}, vi.fn())).rejects.toMatchObject({
    name: 'WorkerPolicyError', code: 'OG_CONFIG_REFERENCE', message: expect.stringContaining('use a new --run-dir'),
  });
});
