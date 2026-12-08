import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planIndexRefresh, refreshIndexes, refreshResourceGate } from '../../../src/artifacts/index-refresh.js';
import { acquireDirectoryLock } from '../../../src/artifacts/prebuilt-build-lock.js';
import { getGraphIndexDir, loadUserGraphConfigs } from '../../../src/artifacts/types.js';
import { syncFortemiCoreIndex } from '../../../src/artifacts/fortemi-core-sync.js';

import { root, workspace, state, admitted, write, config, snapshot, setupIndexRefresh, cleanupIndexRefresh } from './index-refresh-test-helpers.js';
beforeEach(() => setupIndexRefresh(vi));
afterEach(() => cleanupIndexRefresh(vi));

describe('index refresh', () => {

  it('plans ordered default, configured, built, cache, and existing session jobs without writes', async () => {
    config(workspace, {
      refs: { scanDirs: ['refs'], defaultBuild: false, buildTier: 'lightweight' },
    });
    write(path.join(workspace, '.aiwg/.index/source/metadata.json'), JSON.stringify({ builtAt: '2026-01-01', entries: {} }));
    write(path.join(workspace, '.aiwg/.index/fortemi-core/project/manifest.json'), '{}');
    write(path.join(workspace, '.aiwg/sessions/catalog.sqlite'), 'existing catalog');
    const before = snapshot(root);
    const report = await refreshIndexes({ cwd: workspace, dryRun: true });
    expect(report.jobs.map(job => [job.kind, job.graph])).toEqual([
      ['graph', 'refs'], ['graph', 'project'], ['graph', 'codebase'], ['graph', 'source'],
      ['cache', 'project'], ['sessions', undefined], ['runtime', undefined], ['models', undefined],
    ]);
    expect(report.jobs.every(job => job.status === 'planned')).toBe(true);
    expect(snapshot(root)).toEqual(before);
    expect(fs.existsSync(state)).toBe(false);
  });

  it('finds the current project from a subdirectory and stops at repository boundaries', () => {
    const jobs = planIndexRefresh({ cwd: path.join(workspace, 'src') });
    expect(jobs).toContainEqual(expect.objectContaining({ workspace }));
    expect(jobs.filter(job => job.scope !== 'host').every(job => job.workspace === workspace)).toBe(true);
    const nested = path.join(workspace, 'nested');
    fs.mkdirSync(path.join(nested, '.git'), { recursive: true });
    const nestedJobs = planIndexRefresh({ cwd: nested });
    expect(nestedJobs).toContainEqual(expect.objectContaining({ workspace: nested }));
    expect(nestedJobs.filter(job => job.scope !== 'host').every(job => job.workspace === nested)).toBe(true);
  });

  it('keeps the physical project boundary when cwd is a symlink into a subdirectory', () => {
    const alias = path.join(root, 'logical-src');
    fs.symlinkSync(path.join(workspace, 'src'), alias, 'dir');
    const jobs = planIndexRefresh({ cwd: alias });
    expect(jobs.map(job => [job.kind, job.graph])).toEqual([
      ['graph', 'project'], ['graph', 'codebase'], ['runtime', undefined], ['models', undefined],
    ]);
    expect(jobs.filter(job => job.scope !== 'host').every(job => job.workspace === workspace)).toBe(true);
  });

  it('is not gated by the worker cap, since a refresh is not a worker launch', async () => {
    const live = { supported: true, availMemGb: 16, loadRatio: 0, memPsiAvg10: 0, memPsiAvg60: 0, freeDiskGb: 100 };
    expect(await refreshResourceGate(workspace, { ...live, workers: 12 })).toEqual({ ok: true, reason: undefined });
    expect(await refreshResourceGate(workspace, live)).toEqual({ ok: true, reason: undefined });
  });

  it('uses the dispatch gate with 8 GiB memory and 0.8 load per core, including stricter configured limits', async () => {
    const live = { supported: true, availMemGb: 8, loadRatio: 0.8, memPsiAvg10: 0, memPsiAvg60: 0, freeDiskGb: 100 };
    expect(await refreshResourceGate(workspace, live)).toEqual({ ok: true, reason: undefined });
    expect(await refreshResourceGate(workspace, { ...live, availMemGb: 7.9 })).toMatchObject({ ok: false });
    expect(await refreshResourceGate(workspace, { ...live, loadRatio: 0.81 })).toMatchObject({ ok: false });
    expect(await refreshResourceGate(workspace, { ...live, memPsiAvg10: 31 })).toMatchObject({ ok: false });
    write(path.join(workspace, '.aiwg/aiwg.config'), JSON.stringify({
      build: { resource_preflight: { dispatch: { min_avail_mem_gb: 10 } } },
    }));
    expect(await refreshResourceGate(workspace, live)).toMatchObject({ ok: false });
    write(path.join(workspace, '.aiwg/aiwg.config'), '{invalid');
    await expect(refreshResourceGate(workspace, live)).rejects.toThrow();
  });

  it('builds incrementally, then skips unchanged graphs and caches without rewriting outputs', async () => {
    await refreshIndexes({ cwd: workspace, only: 'runtime' }, admitted);
    const first = await refreshIndexes({ cwd: workspace }, admitted);
    expect(first.totals).toMatchObject({ ok: 3, skipped: 1, errors: 0 });
    loadUserGraphConfigs(workspace);
    syncFortemiCoreIndex(workspace, { graph: 'project' });
    const before = snapshot(path.join(workspace, '.aiwg/.index'));
    const second = await refreshIndexes({ cwd: workspace }, admitted);
    expect(second.status).toBe('ok');
    expect(second.jobs).toHaveLength(5);
    expect(second.jobs.every(job => job.status === 'skipped' && job.reason === 'unchanged')).toBe(true);
    expect(snapshot(path.join(workspace, '.aiwg/.index'))).toEqual(before);
    expect(fs.existsSync(path.join(state, 'index-refresh-checkpoint.json'))).toBe(false);

    write(path.join(workspace, '.aiwg/requirements/UC-002.md'), '# Added requirement\n');
    const changed = await refreshIndexes({ cwd: workspace }, admitted);
    expect(changed.jobs.find(job => job.graph === 'project' && job.kind === 'graph')?.status).toBe('ok');
    expect(changed.jobs.find(job => job.kind === 'cache')?.status).toBe('ok');
    fs.unlinkSync(path.join(workspace, '.aiwg/requirements/UC-002.md'));
    const deleted = await refreshIndexes({ cwd: workspace }, admitted);
    expect(deleted.jobs[0].status).toBe('ok');
    expect(JSON.parse(fs.readFileSync(path.join(workspace, '.aiwg/.index/project/metadata.json'), 'utf8')).entries)
      .not.toHaveProperty('.aiwg/requirements/UC-002.md');
    const full = await refreshIndexes({ cwd: workspace, full: true }, admitted);
    expect(full.mode).toBe('full');
    expect(full.jobs.every(job => job.status === 'ok')).toBe(true);
  });

  it('skips a concurrent invocation with locked status and leaves the checkpoint alone', async () => {
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    let unblock!: () => void;
    const blocked = new Promise<void>(resolve => { unblock = resolve; });
    const first = refreshIndexes({ cwd: workspace }, { gate: async () => { entered(); await blocked; return { ok: true }; } });
    await started;
    const checkpoint = fs.readFileSync(path.join(state, 'index-refresh-checkpoint.json'), 'utf8');
    try {
      const second = await refreshIndexes({ cwd: workspace }, admitted);
      expect(second).toMatchObject({ status: 'skipped', reason: 'locked', totals: { errors: 0 } });
      expect(fs.readFileSync(path.join(state, 'index-refresh-checkpoint.json'), 'utf8')).toBe(checkpoint);
    } finally {
      unblock();
      await first;
    }
  });

  it('reclaims a same-host dead PID lease and preserves live and foreign-host leases', async () => {
    const lock = path.join(state, 'index-refresh.lock');
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === 123456789) throw Object.assign(new Error('dead'), { code: 'ESRCH' });
      return true;
    });
    write(path.join(lock, 'owner'), `123456789:${randomUUID()}:${os.hostname()}\n`);
    expect((await refreshIndexes({ cwd: workspace }, admitted)).status).toBe('ok');
    expect(fs.existsSync(lock)).toBe(false);
    const release = await acquireDirectoryLock(lock);
    try {
      expect((await refreshIndexes({ cwd: workspace }, admitted)).reason).toBe('locked');
    } finally { await release(); }
    write(path.join(lock, 'owner'), `123456789:${randomUUID()}:another-host\n`);
    expect((await refreshIndexes({ cwd: workspace }, admitted)).reason).toBe('locked');
    expect(kill).toHaveBeenCalledWith(123456789, 0);
  });

  it('resumes after interruption and skips completed jobs from the matching checkpoint', async () => {
    await expect(refreshIndexes({ cwd: workspace, full: true }, {
      ...admitted,
      afterJob: (_job, count) => { if (count === 1) throw new Error('simulated interruption'); },
    })).rejects.toThrow('simulated interruption');
    const checkpointPath = path.join(state, 'index-refresh-checkpoint.json');
    const checkpoint = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
    expect(checkpoint).toMatchObject({ mode: 'full', completed: [checkpoint.jobs[0]] });
    expect(checkpoint.runId).toBeTypeOf('string');
    const graphDirectory = getGraphIndexDir(workspace, 'project');
    const before = snapshot(graphDirectory);
    const report = await refreshIndexes({ cwd: workspace, full: true }, admitted);
    expect(report.jobs[0]).toMatchObject({ status: 'skipped', reason: 'checkpoint' });
    expect(report.jobs[1].status).toBe('ok');
    expect(snapshot(graphDirectory)).toEqual(before);
    expect(fs.existsSync(checkpointPath)).toBe(false);
  });

  it('does not reuse a checkpoint for another mode or job list', async () => {
    const interrupt = { ...admitted, afterJob: () => { throw new Error('stop'); } };
    await expect(refreshIndexes({ cwd: workspace }, interrupt)).rejects.toThrow('stop');
    const full = await refreshIndexes({ cwd: workspace, full: true }, admitted);
    expect(full.jobs.every(job => job.reason !== 'checkpoint')).toBe(true);
    await expect(refreshIndexes({ cwd: workspace, full: true }, interrupt)).rejects.toThrow('stop');
    config(workspace, { extra: { scanDirs: ['src'], defaultBuild: false } });
    const changedPlan = await refreshIndexes({ cwd: workspace, full: true }, admitted);
    expect(changedPlan.jobs.every(job => job.reason !== 'checkpoint')).toBe(true);
  });

  it('checks the gate before every job and keeps progress on deferral', async () => {
    const gate = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValue({ ok: false, reason: 'memory pressure' });
    const report = await refreshIndexes({ cwd: workspace }, { gate });
    expect(report).toMatchObject({ status: 'deferred', reason: 'memory pressure', totals: { ok: 1, deferred: 1, errors: 0 } });
    expect(gate).toHaveBeenCalledTimes(2);
    const checkpointPath = path.join(state, 'index-refresh-checkpoint.json');
    expect(JSON.parse(fs.readFileSync(checkpointPath, 'utf8')).completed).toHaveLength(1);
    const next = await refreshIndexes({ cwd: workspace }, admitted);
    expect(next.jobs[0].reason).toBe('checkpoint');
    expect(next.jobs[1].status).toBe('ok');
    expect(fs.existsSync(checkpointPath)).toBe(false);
  });

  it('skips all session jobs with one sqlite remedy while completing graph jobs', async () => {
    const other = path.join(root, 'other');
    config(other);
    for (const ws of [workspace, other]) write(path.join(ws, '.aiwg/sessions/catalog.sqlite'), 'catalog');
    const available = vi.fn(async () => false);
    const report = await refreshIndexes({ workspaces: [workspace, other] }, { ...admitted, sessionsAvailable: available });
    expect(report.status).toBe('partial');
    expect(report.totals.errors).toBe(0);
    expect(report.jobs.filter(job => job.kind === 'sessions').every(job => job.reason === 'sqlite unavailable')).toBe(true);
    expect(report.jobs.filter(job => job.kind === 'graph' && job.workspace === workspace).every(job => job.status === 'ok')).toBe(true);
    expect(report.messages).toEqual(['Session refresh skipped: run `aiwg features install sqlite`.']);
    expect(available).toHaveBeenCalledTimes(1);
  });
});
