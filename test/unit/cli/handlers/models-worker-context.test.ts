// Production resolve delegates bootstrap to the existing project-local context owner.
import { afterEach, expect, it, vi } from 'vitest';
import * as context from '../../../../src/config/worker-context.js';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture, roots } from './models-invocation.fixtures.js';
import { resolveDirect, ensureResolvedWorkerContext } from '../../../../src/cli/handlers/models-worker-resolve.js';
import type { WorkerCommandPlan } from '../../../../src/serve/worker-invocation.js';
import type { WorkerPlanSnapshot } from '../../../../src/models/resolver.js';

const plan = { invocation: { readiness: 'launchable', cwd: '/synthetic/work', selected: { cli: 'worker' } } } as WorkerCommandPlan;
const snapshot = { config: { parallelism: { clis: { worker: { adapter: 'providers:codex' } } } } } as WorkerPlanSnapshot;
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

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

it.each(['json', 'shell'])('#4767 names missing Cursor bootstrap and the recovery command in %s output', async format => {
  const f = await fixture('cursor', 'shell', true);
  const ensure = context.ensureWorkerContextBootstrap;
  vi.spyOn(context, 'ensureWorkerContextBootstrap').mockImplementation(options => ensure({
    ...options, deployFn: ({ providers }) => ({ providers }),
  }));
  const status = context.workerContextBootstrapStatus({ workdir: f.request.workdir, provider: 'cursor' });
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const args = ['resolve', ...Object.entries(f.request).map(([key, value]) => `--${key.replace('_', '-')}=${value}`), `--format=${format}`];
  const result = await resolveDirect({ args, rawArgs: ['models', ...args], cwd: f.root, frameworkRoot: process.cwd() }, {
    load: async () => ({ snapshot: f.snapshot, drivers: f.drivers }), now: () => f.now, ensureContext: ensureResolvedWorkerContext,
  });
  expect(result.exitCode).toBe(2);
  const output = JSON.parse(String((format === 'shell' ? error : log).mock.calls.at(-1)?.[0]));
  expect(output.status).toBe('blocked');
  expect(output.invocation).toBeUndefined();
  expect(output.diagnostics).toHaveLength(1);
  const diagnostic = output.diagnostics[0];
  expect(diagnostic).toMatchObject({ code: 'OG_WORKER_CONTEXT_UNAVAILABLE', pointer: '/request/workdir' });
  expect(diagnostic.message).toContain(f.request.workdir);
  for (const missing of status.missing) expect(diagnostic.message).toContain(missing);
  expect(diagnostic.message).toContain(`aiwg use all --provider cursor --scope project --target ${f.request.workdir} --yes`);
  expect(diagnostic.message).not.toContain('Invalid request or configuration reference');
});

it('#4767 returns a qualified Cursor route without redeploying its native bootstrap', async () => {
  const f = await fixture('cursor', 'shell', true);
  const ensure = context.ensureWorkerContextBootstrap;
  const deploy = vi.fn(() => { throw new Error('must not redeploy a complete native bootstrap'); });
  vi.spyOn(context, 'ensureWorkerContextBootstrap').mockImplementation(options => ensure({ ...options, deployFn: deploy }));
  const skills = path.join(f.request.workdir, '.cursor/skills');
  const rules = path.join(f.request.workdir, '.cursor/rules');
  for (const dir of [skills, rules]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(skills, 'fixture.md'), 'Synthetic kernel skill.');
  await writeFile(path.join(rules, 'RULES-INDEX.mdc'), '[fixture](./fixture.mdc)');
  await writeFile(path.join(rules, 'fixture.mdc'), '---\nalwaysApply: true\n---\nSynthetic kernel rule.');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const args = ['resolve', ...Object.entries(f.request).map(([key, value]) => `--${key.replace('_', '-')}=${value}`), '--format=json'];
  const result = await resolveDirect({ args, rawArgs: ['models', ...args], cwd: f.root, frameworkRoot: process.cwd() }, {
    load: async () => ({ snapshot: f.snapshot, drivers: f.drivers }), now: () => f.now, ensureContext: ensureResolvedWorkerContext,
  });
  expect(result.exitCode).toBe(0);
  const output = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
  expect(output.invocation).toMatchObject({ readiness: 'launchable', selected: { cli: 'cursor' } });
  expect(deploy).not.toHaveBeenCalled();
});
