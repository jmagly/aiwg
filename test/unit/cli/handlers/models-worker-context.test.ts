// Production resolve delegates bootstrap to the existing project-local context owner.
import { afterEach, expect, it, vi } from 'vitest';
import * as context from '../../../../src/config/worker-context.js';
import { ensureResolvedWorkerContext } from '../../../../src/cli/handlers/models-worker-resolve.js';
import type { WorkerCommandPlan } from '../../../../src/serve/worker-invocation.js';
import type { WorkerPlanSnapshot } from '../../../../src/models/resolver.js';

const plan = { invocation: { readiness: 'launchable', cwd: '/synthetic/work', selected: { cli: 'worker' } } } as WorkerCommandPlan;
const snapshot = { config: { parallelism: { clis: { worker: { adapter: 'providers:codex' } } } } } as WorkerPlanSnapshot;
afterEach(() => vi.restoreAllMocks());

it.each([true, false])('T-OG-04 prepares selected context before returning resolve JSON (changed %s)', async ensured => {
  const ensure = vi.spyOn(context, 'ensureWorkerContextBootstrap').mockResolvedValue({ ensured, providers: ['codex'], skippedBridges: [] });
  expect(await ensureResolvedWorkerContext(plan, snapshot)).toBe(ensured);
  expect(ensure).toHaveBeenCalledExactlyOnceWith({ workdir: '/synthetic/work', provider: 'codex', projectLocal: true });
});

it('T-OG-04 leaves blocked and preview plans unprepared', async () => {
  const ensure = vi.spyOn(context, 'ensureWorkerContextBootstrap');
  expect(await ensureResolvedWorkerContext({} as WorkerCommandPlan, snapshot)).toBe(false);
  expect(await ensureResolvedWorkerContext({ invocation: { readiness: 'preview' } } as WorkerCommandPlan, snapshot)).toBe(false);
  expect(ensure).not.toHaveBeenCalled();
});

it.each([undefined, ''])('T-OG-04 leaves launchable plans without a workdir unprepared (%s)', async cwd => {
  const ensure = vi.spyOn(context, 'ensureWorkerContextBootstrap')
    .mockResolvedValue({ ensured: true, providers: ['codex'], skippedBridges: [] });
  const missingWorkdir = { invocation: { ...plan.invocation, cwd } } as WorkerCommandPlan;
  expect(await ensureResolvedWorkerContext(missingWorkdir, snapshot)).toBe(false);
  expect(ensure).not.toHaveBeenCalled();
});

it('T-OG-04 refuses an unmapped worker before deploying context', async () => {
  const ensure = vi.spyOn(context, 'ensureWorkerContextBootstrap');
  await expect(ensureResolvedWorkerContext(plan, { config: {} } as WorkerPlanSnapshot))
    .rejects.toMatchObject({ code: 'OG_WORKER_CONTEXT_UNAVAILABLE', workdir: '/synthetic/work' });
  expect(ensure).not.toHaveBeenCalled();
});
