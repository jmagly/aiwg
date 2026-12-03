
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';

import path from 'node:path';
import { planIndexRefresh, refreshIndexes, runIndexRefresh } from '../../../src/artifacts/index-refresh.js';
import { acquireDirectoryLock } from '../../../src/artifacts/prebuilt-build-lock.js';

import * as resourcePreflight from '../../../tools/scripts/resource-preflight.mjs';

import * as providerInventory from '../../../src/providers/provider-inventory.js';
import * as modelDiscovery from '../../../src/models/model-discovery.js';
import { LocalIssueProviderCore } from '../../../src/issues/local.js';
import { RuntimeDiscovery } from '../../../src/smiths/toolsmith/runtime-discovery.mjs';
import { discoverWorkspaceHistories, readDiscoveryManifest, writeDiscoveryManifest } from '../../../src/sessions/workspace-discovery.js';

import { root, workspace, state, admitted, write, config, snapshot, setupIndexRefresh, cleanupIndexRefresh } from './index-refresh-test-helpers.js';
beforeEach(() => setupIndexRefresh(vi));
afterEach(() => cleanupIndexRefresh(vi));

describe('index refresh', () => {

  it('scans to depth four, excludes caches, and deduplicates repeated workspaces', () => {
    const tree = path.join(root, 'dev');
    for (const relative of ['a', 'a/b/c/d', 'a/b/c/d/e', 'node_modules/ignored', '.git/ignored', '.worktrees/ignored', 'aiwg-wt/ignored']) config(path.join(tree, relative));
    fs.symlinkSync(workspace, path.join(tree, 'link'), 'dir');
    const jobs = planIndexRefresh({ root: tree, workspaces: [workspace, workspace], only: 'graphs' });
    expect([...new Set(jobs.map(job => job.workspace))]).toEqual([path.join(tree, 'a'), path.join(tree, 'a/b/c/d'), workspace].sort());
  });

  it('scans two roots and follows symlinked workspaces once across roots and explicit selections', () => {
    const first = path.join(root, 'first');
    const second = path.join(root, 'second');
    const other = path.join(second, 'other');
    fs.mkdirSync(first);
    config(other);
    fs.symlinkSync(workspace, path.join(first, 'linked-workspace'), 'dir');
    const jobs = planIndexRefresh({ cwd: root, root: ['first', 'second', 'first'], workspaces: [other], only: 'graphs' });
    expect(jobs.map(job => job.workspace)).toEqual([other, other, workspace, workspace].sort());
  });

  it('stops symlink cycles and ignores dangling links and links to files', () => {
    const tree = path.join(root, 'tree');
    config(path.join(tree, 'project'));
    fs.symlinkSync(tree, path.join(tree, 'project', 'cycle'), 'dir');
    fs.symlinkSync(path.join(root, 'missing'), path.join(tree, 'dangling'), 'dir');
    fs.symlinkSync(path.join(workspace, 'src/example.ts'), path.join(tree, 'file'));
    fs.symlinkSync('self', path.join(tree, 'self'), 'dir');
    const jobs = planIndexRefresh({ root: tree, only: 'graphs' });
    expect(jobs.map(job => job.workspace)).toEqual([path.join(tree, 'project'), path.join(tree, 'project')]);
  });

  it('preserves the depth limit through directory symlinks', () => {
    const tree = path.join(root, 'tree');
    const target = path.join(root, 'target');
    fs.mkdirSync(tree);
    config(path.join(target, 'a/b/c'));
    config(path.join(target, 'a/b/c/d'));
    fs.symlinkSync(target, path.join(tree, 'link'), 'dir');
    const jobs = planIndexRefresh({ root: tree, only: 'graphs' });
    expect(jobs.map(job => job.workspace)).toEqual([path.join(target, 'a/b/c'), path.join(target, 'a/b/c')]);
  });

  it('accepts repeated root and workspace CLI flags together', async () => {
    const first = path.join(root, 'first');
    const second = path.join(root, 'second');
    const explicit = path.join(root, 'explicit');
    config(path.join(first, 'one'));
    config(path.join(second, 'two'));
    config(explicit);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const report = await runIndexRefresh([
      '--root', first, '--root', second, '--workspace', workspace, '--workspace', explicit,
      '--dry-run', '--only', 'graphs', '--json',
    ]);
    expect(report.status).toBe('ok');
    expect([...new Set(report.jobs.map(job => job.workspace))]).toEqual([
      explicit, path.join(first, 'one'), path.join(second, 'two'), workspace,
    ].sort());
    expect(report.jobs).toHaveLength(8);
  });

  it('isolates graph registrations with the same name across workspaces and honors --only', async () => {
    const other = path.join(root, 'other');
    config(other, { custom: { scanDirs: ['other-docs'], defaultBuild: false } });
    config(workspace, { custom: { scanDirs: ['docs'], defaultBuild: false } });
    write(path.join(workspace, 'docs/a.md'), '# First\n');
    write(path.join(other, 'other-docs/b.md'), '# Second\n');
    const report = await refreshIndexes({ workspaces: [workspace, other], only: 'graphs' }, admitted);
    expect(report.totals.errors).toBe(0);
    for (const [ws, expected] of [[workspace, 'docs/a.md'], [other, 'other-docs/b.md']]) {
      const index = JSON.parse(fs.readFileSync(path.join(ws, '.aiwg/.index/custom/metadata.json'), 'utf8'));
      expect(Object.keys(index.entries)).toEqual([expected]);
    }
    expect(planIndexRefresh({ cwd: workspace, only: 'sessions' })).toEqual([]);
    expect(planIndexRefresh({ cwd: workspace, only: 'caches' })).toEqual([]);
  });

  it('keeps shared global graphs idempotent across workspaces with different package files', async () => {
    const other = path.join(root, 'other');
    config(other);
    write(path.join(workspace, 'package.json'), '{"name":"first"}');
    write(path.join(other, 'package.json'), '{"name":"second"}');
    const shared = path.join(root, 'shared-docs');
    write(path.join(shared, 'a.md'), '# Shared note\n');
    write(path.join(process.env.HOME!, '.aiwg/aiwg.config'), JSON.stringify({
      index: { graphs: { notes: { scanDirs: [shared], defaultBuild: false } } },
    }));
    const options = { workspaces: [workspace, other], only: 'graphs' as const };
    expect((await refreshIndexes(options, admitted)).totals.errors).toBe(0);
    const directory = path.join(process.env.XDG_DATA_HOME!, 'aiwg/index/notes');
    const before = snapshot(directory);
    const report = await refreshIndexes(options, admitted);
    expect(report.jobs.filter(job => job.graph === 'notes').every(job => job.reason === 'unchanged')).toBe(true);
    expect(snapshot(directory)).toEqual(before);
  });

  it.each([false, true])('clears the checkpoint after a completed run with operational errors (all jobs fail: %s)', async (allFail) => {
    const gate = vi.fn().mockRejectedValueOnce(new Error('operational failure'));
    if (allFail) gate.mockRejectedValue(new Error('operational failure'));
    else gate.mockResolvedValue({ ok: true });
    const report = await refreshIndexes({ cwd: workspace, full: true }, { gate });
    expect(report).toMatchObject({ status: allFail ? 'error' : 'partial',
      totals: { jobs: 4, errors: allFail ? 4 : 1, ok: allFail ? 0 : 3, skipped: 0, deferred: 0 } });
    expect(gate).toHaveBeenCalledTimes(4);
    expect(report.jobs[0].error).toBe('operational failure');
    expect(fs.existsSync(path.join(state, 'index-refresh-checkpoint.json'))).toBe(false);
    const nextGate = vi.fn(admitted.gate);
    const next = await refreshIndexes({ cwd: workspace, full: true }, { gate: nextGate });
    expect(next).toMatchObject({ status: 'ok', totals: { jobs: 4, ok: 4, errors: 0 } });
    expect(nextGate).toHaveBeenCalledTimes(4);
    expect(next.jobs.every(job => job.status === 'ok')).toBe(true);
    expect(fs.existsSync(path.join(state, 'index-refresh-checkpoint.json'))).toBe(false);
  });

  it('keeps a deferred checkpoint even after an operational error', async () => {
    const gate = vi.fn().mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error('operational failure'))
      .mockResolvedValue({ ok: false, reason: 'memory pressure' });
    const report = await refreshIndexes({ cwd: workspace }, { gate });
    expect(report.totals).toMatchObject({ jobs: 4, ok: 1, errors: 1, deferred: 1 });
    expect(report.jobs.map(job => job.status)).toEqual(['ok', 'error', 'deferred', 'planned']);
    const checkpointPath = path.join(state, 'index-refresh-checkpoint.json');
    const checkpoint = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
    expect(checkpoint.completed).toEqual([checkpoint.jobs[0]]);
    const nextGate = vi.fn(admitted.gate);
    const next = await refreshIndexes({ cwd: workspace }, { gate: nextGate });
    expect(next).toMatchObject({ status: 'ok', totals: { jobs: 4, ok: 3, skipped: 1, errors: 0, deferred: 0 } });
    expect(next.jobs[0]).toMatchObject({ status: 'skipped', reason: 'checkpoint' });
    expect(next.jobs.slice(1).every(job => job.status === 'ok')).toBe(true);
    expect(nextGate).toHaveBeenCalledTimes(3);
    expect(fs.existsSync(checkpointPath)).toBe(false);
  });

  it('resumes a run aborted during its last job', async () => {
    const controller = new AbortController();
    const jobs = planIndexRefresh({ cwd: workspace, full: true });
    const gate = vi.fn(async () => {
      if (gate.mock.calls.length === jobs.length) {
        controller.abort();
        controller.signal.throwIfAborted();
      }
      return { ok: true };
    });
    await expect(refreshIndexes({ cwd: workspace, full: true, signal: controller.signal }, {
      gate,
    })).rejects.toThrow();
    expect(gate).toHaveBeenCalledTimes(jobs.length);
    const checkpointPath = path.join(state, 'index-refresh-checkpoint.json');
    expect(JSON.parse(fs.readFileSync(checkpointPath, 'utf8')).completed).toHaveLength(jobs.length - 1);
    const next = await refreshIndexes({ cwd: workspace, full: true }, admitted);
    expect(next.jobs.slice(0, -1).every(job => job.reason === 'checkpoint')).toBe(true);
    expect(next.jobs.at(-1)?.status).toBe('ok');
    expect(fs.existsSync(checkpointPath)).toBe(false);
  });

  it('records graph failures and emits the versioned JSON contract with a failing exit code', async () => {
    write(path.join(workspace, '.aiwg/.index/project'), 'blocks graph output');
    const report = await refreshIndexes({ cwd: workspace }, admitted);
    expect(report).toMatchObject({ status: 'partial', totals: { errors: 1, ok: 3 } });
    expect(report.jobs[0].error).toBeTypeOf('string');
    expect(fs.existsSync(path.join(state, 'index-refresh-checkpoint.json'))).toBe(false);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const cli = await runIndexRefresh(['--only', 'invalid', '--json'], workspace);
    expect(cli.status).toBe('error');
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({ contractVersion: '1.0.0', command: 'index.refresh', status: 'error' });
    process.exitCode = 0;
    log.mockClear();
    await runIndexRefresh(['--workspace', workspace, '--dry-run', '--json']);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({ status: 'ok', mode: 'incremental' });
    expect(process.exitCode).toBe(0);
  });

  it('plans runtime, models, and existing local issues in dry runs without writes', async () => {
    fs.mkdirSync(path.join(workspace, '.aiwg/issues/items'), { recursive: true });
    const before = snapshot(root);
    const jobs = planIndexRefresh({ cwd: workspace });
    const report = await refreshIndexes({ cwd: workspace, dryRun: true });
    expect(report.jobs).toEqual(jobs);
    expect(jobs.slice(-3).map(job => job.kind)).toEqual(['runtime', 'issues', 'models']);
    expect(jobs.slice(-3).every(job => job.status === 'planned')).toBe(true);
    expect(snapshot(root)).toEqual(before);
    expect(providerInventory.collectProviderInventory).not.toHaveBeenCalled();
  });

  it('leaves workspaces without local issue storage out of the issues plan', () => {
    expect(planIndexRefresh({ cwd: workspace, only: 'issues' })).toEqual([]);
  });

  it.each(['runtime', 'models', 'issues'] as const)('accepts --only %s in the JSON CLI contract', async only => {
    fs.mkdirSync(path.join(workspace, '.aiwg/issues/items'), { recursive: true });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const report = await runIndexRefresh(['--only', only, '--dry-run', '--json'], workspace);
    expect(report.jobs).toEqual([{ kind: only, ...(only === 'models' ? { scope: 'host' } : { workspace }), status: 'planned', wallMs: 0 }]);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(log.mock.calls[0][0] as string)).toEqual(report);
    expect(process.exitCode).toBe(0);
  });

  it('executes --only runtime with one JSON report and no discovery chatter', async () => {
    vi.spyOn(resourcePreflight, 'readLiveHostResources').mockReturnValue({
      supported: true, availMemGb: 16, loadRatio: 0, memPsiAvg10: 0, memPsiAvg60: 0, freeDiskGb: 100,
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const report = await runIndexRefresh(['--only', 'runtime', '--json'], workspace);
    expect(report).toMatchObject({ status: 'ok', totals: { jobs: 1, ok: 1, errors: 0 } });
    expect(report.jobs[0]).toMatchObject({ kind: 'runtime', workspace, status: 'ok' });
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(log.mock.calls[0][0] as string)).toEqual(report);
    expect(process.exitCode).toBe(0);
  });

  it('runs only runtime for the selected workspace and keeps output quiet', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const report = await refreshIndexes({ cwd: workspace, only: 'runtime' }, admitted);
    expect(report).toMatchObject({ status: 'ok', totals: { jobs: 1, ok: 1, errors: 0 } });
    expect(report.jobs[0]).toMatchObject({ kind: 'runtime', workspace, status: 'ok' });
    const catalog = JSON.parse(fs.readFileSync(path.join(workspace, '.aiwg/smiths/toolsmith/runtime.json'), 'utf8'));
    expect(catalog.environment.workingDir).toBe(workspace);
    expect(providerInventory.collectProviderInventory).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(workspace, '.aiwg/.index'))).toBe(false);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['runtime', 'models', 'issues'] as const)('uses the %s shortcut and forces a full refresh', async only => {
    fs.mkdirSync(path.join(workspace, '.aiwg/issues/items'), { recursive: true });
    const first = await refreshIndexes({ cwd: workspace, only }, admitted);
    expect(first.jobs[0].status).toBe('ok');
    const before = snapshot(root);
    const second = await refreshIndexes({ cwd: workspace, only }, admitted);
    expect(second.jobs[0]).toMatchObject({ kind: only, status: 'skipped', reason: 'unchanged' });
    expect(snapshot(root)).toEqual(before);
    const full = await refreshIndexes({ cwd: workspace, only, full: true }, admitted);
    expect(full).toMatchObject({ mode: 'full', totals: { jobs: 1, ok: 1, errors: 0 } });
    expect(full.jobs[0].status).toBe('ok');
  });

  it.each(['runtime', 'models', 'issues'] as const)('isolates a %s failure and clears the finished run checkpoint', async kind => {
    fs.mkdirSync(path.join(workspace, '.aiwg/issues/items'), { recursive: true });
    const failed = kind === 'runtime'
      ? vi.spyOn(RuntimeDiscovery.prototype, 'discover').mockRejectedValue(new Error('runtime failed'))
      : kind === 'models'
        ? vi.spyOn(modelDiscovery, 'resolveDynamicModelCatalog').mockRejectedValue(new Error('models failed'))
        : vi.spyOn(LocalIssueProviderCore.prototype, 'rebuildIssueIndex').mockRejectedValue(new Error('issues failed'));
    const gate = vi.fn(admitted.gate);
    const report = await refreshIndexes({ cwd: workspace }, { gate });
    expect(report).toMatchObject({ status: 'partial', totals: { jobs: 5, ok: 4, errors: 1 } });
    expect(report.jobs.find(job => job.kind === kind)).toMatchObject({ status: 'error', error: `${kind} failed` });
    expect(report.jobs.filter(job => job.kind !== kind).every(job => job.status === 'ok')).toBe(true);
    expect(gate).toHaveBeenCalledTimes(5);
    expect(fs.existsSync(path.join(state, 'index-refresh-checkpoint.json'))).toBe(false);
    failed.mockRestore();
    gate.mockClear();
    const next = await refreshIndexes({ cwd: workspace }, { gate });
    expect(next).toMatchObject({ status: 'ok', totals: { jobs: 5, ok: 2, errors: 0, skipped: 3 } });
    expect(next.jobs.find(job => job.kind === kind)?.status).toBe('ok');
    // Runtime discovery and issue indexing add project inputs after the graph job.
    expect(next.jobs.find(job => job.kind === 'graph' && job.graph === 'project')?.status).toBe('ok');
    expect(next.jobs.filter(job => job.kind !== kind && job.graph !== 'project')
      .every(job => job.status === 'skipped' && job.reason === 'unchanged')).toBe(true);
    expect(gate).toHaveBeenCalledTimes(5);
    expect(fs.existsSync(path.join(state, 'index-refresh-checkpoint.json'))).toBe(false);
  });

  it.each(['runtime', 'models', 'issues'] as const)('resumes only the failed %s job after interruption', async kind => {
    fs.mkdirSync(path.join(workspace, '.aiwg/issues/items'), { recursive: true });
    const failed = kind === 'runtime'
      ? vi.spyOn(RuntimeDiscovery.prototype, 'discover').mockRejectedValueOnce(new Error('runtime failed'))
      : kind === 'models'
        ? vi.spyOn(modelDiscovery, 'resolveDynamicModelCatalog').mockRejectedValueOnce(new Error('models failed'))
        : vi.spyOn(LocalIssueProviderCore.prototype, 'rebuildIssueIndex').mockRejectedValueOnce(new Error('issues failed'));
    const attempted: string[] = [];
    await expect(refreshIndexes({ cwd: workspace, full: true }, {
      ...admitted,
      afterJob: (job) => {
        attempted.push(job.status);
        if (attempted.length === 5) throw new Error('simulated interruption');
      },
    })).rejects.toThrow('simulated interruption');
    expect(attempted.filter(status => status === 'ok')).toHaveLength(4);
    expect(attempted.filter(status => status === 'error')).toHaveLength(1);
    expect(failed).toHaveBeenCalledOnce();
    const checkpointPath = path.join(state, 'index-refresh-checkpoint.json');
    const checkpoint = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
    expect(checkpoint.jobs).toHaveLength(5);
    expect(checkpoint.completed).toEqual(checkpoint.jobs.filter((key: string) => JSON.parse(key)[0] !== kind));
    const gate = vi.fn(admitted.gate);
    const next = await refreshIndexes({ cwd: workspace, full: true }, { gate });
    expect(next).toMatchObject({ status: 'ok', totals: { jobs: 5, ok: 1, skipped: 4, errors: 0 } });
    expect(next.jobs.find(job => job.kind === kind)?.status).toBe('ok');
    expect(next.jobs.filter(job => job.kind !== kind).every(job => job.status === 'skipped' && job.reason === 'checkpoint')).toBe(true);
    expect(gate).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledTimes(2);
    expect(fs.existsSync(path.join(state, 'index-refresh-checkpoint.json'))).toBe(false);
  });

  it.each(['runtime', 'models', 'issues'] as const)('applies the host lock and resource gate to %s jobs', async only => {
    fs.mkdirSync(path.join(workspace, '.aiwg/issues/items'), { recursive: true });
    const release = await acquireDirectoryLock(path.join(state, 'index-refresh.lock'));
    const gate = vi.fn(async () => ({ ok: false, reason: 'memory pressure' }));
    try {
      const locked = await refreshIndexes({ cwd: workspace, only }, { gate });
      expect(locked.jobs[0]).toMatchObject({ kind: only, status: 'skipped', reason: 'locked' });
      expect(gate).not.toHaveBeenCalled();
    } finally { await release(); }
    const deferred = await refreshIndexes({ cwd: workspace, only }, { gate });
    expect(deferred).toMatchObject({ status: 'deferred', totals: { jobs: 1, deferred: 1, errors: 0 } });
    expect(deferred.jobs[0]).toMatchObject({ kind: only, reason: 'memory pressure' });
    expect(gate).toHaveBeenCalledOnce();
    const checkpoint = JSON.parse(fs.readFileSync(path.join(state, 'index-refresh-checkpoint.json'), 'utf8'));
    expect(checkpoint.completed).toEqual([]);
    expect((await refreshIndexes({ cwd: workspace, only }, admitted)).jobs[0].status).toBe('ok');
  });

  it('never discovers a provider root that was not already authorized', async () => {
    const authorized = path.join(root, 'authorized-claude');
    write(path.join(authorized, 'one.jsonl'), JSON.stringify({ type: 'user', sessionId: 'one', cwd: workspace, message: { role: 'user', content: 'hello' } }) + '\n');
    const hiddenCodex = path.join(root, 'unauthorized-codex');
    write(path.join(hiddenCodex, 'two.jsonl'), '{}\n');
    const manifest = await discoverWorkspaceHistories({
      workspace, expectedProviders: ['claude', 'codex'],
      authorizedRoots: { claude: [authorized] }, codexRoot: hiddenCodex,
    });
    expect(manifest.authorizedRoots).toEqual({ claude: [authorized] });
    expect(manifest.sources.map(source => source.provider)).toEqual(['claude']);
    const saved = path.join(workspace, '.aiwg/sessions/discovery-manifest.json');
    await writeDiscoveryManifest(saved, manifest);
    expect((await readDiscoveryManifest(saved)).authorizedRoots).toEqual({ claude: [authorized] });
  });
});
