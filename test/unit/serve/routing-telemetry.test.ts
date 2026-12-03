import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissionConductor, type MissionPlan, type ConductorOptions } from '../../../src/serve/mission-conductor.js';
import { FleetMissionConductor } from '../../../src/serve/fleet-mission-conductor.js';
import { markLatestWorkerTelemetry, completeConductorTelemetry, runRoutedWorker } from '../../../src/activity-log/routing-telemetry.js';
import { routingReport } from '../../../src/cost/routing-report.js';
import { flowPlaybookToMission } from '../../../src/flow/playbook-contracts.js';
import * as storage from '../../../src/storage/index.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'conductor-2651-')); vi.stubEnv('HOME', root); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
const executor = { executorId: 'offline', name: 'fixture', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), transportEndpoints: {}, registeredAt: '2026-12-02T00:00:00Z' } as any;
const plan: MissionPlan = { missionId: 'session', goal: 'bounded work', completionCriterion: 'checks pass',
  cycles: [{ id: 'worker', runtime: 'codex', prompt: 'private prompt', workerTier: 'standard' }] };
const report = async () => routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8'));
function conduct(kind: string, options: ConductorOptions, prior?: any) {
  if (kind === 'fleet') return new FleetMissionConductor({ ...options, cwd: root, runWorker: options.runWorker as any })
    .conduct({ ...plan, orchestratorId: 'root', aggregation: { mode: 'all-pass' },
      cycles: [{ ...plan.cycles[0], workloadKind: 'one-shot-command' }] }, [executor], prior);
  const selected = kind === 'flow' ? flowPlaybookToMission(JSON.parse(readFileSync('test/fixtures/mission-recovery/typed-flow.json', 'utf8')),
    step => ({ id: step.id, runtime: 'codex', prompt: step.id })) : plan;
  return new MissionConductor({ ...options, cwd: root }).conduct(selected, [executor], prior);
}
const event = { revision: 1, observedState: 'succeeded', lastSeen: '2026-12-02T00:00:00Z' };

describe('conductor observations live only in project activity_log', () => {
  it.each(['mission', 'fleet'])('%s records measured usage, UTF-8 summary size and selected use outside the ledger', async kind => {
    const observer = vi.fn().mockReturnValueOnce(800).mockReturnValueOnce(400).mockReturnValue(500);
    const runWorker = () => ({ output: 'private é', usage: { quality: 'reported', inputTokens: 100, outputTokens: 20, costUsd: 0.3 }, events: [event] });
    const ledger = await conduct(kind, { observeOrchestratorContext: observer, runWorker, scoreOutput: () => 1 });
    expect((await report()).workers).toHaveLength(1);
    expect((await report()).workers[0]).toMatchObject({ requested_tier: 'standard', input_tokens: 100, output_tokens: 20, returned_summary_bytes: 10, result_used: true, cost_usd: 0.3 });
    expect(ledger).not.toHaveProperty('orchestrator_peak_context_tokens');
    expect(JSON.stringify(ledger)).not.toContain('aiwg-telemetry:');
    const log = await readFile(join(root, '.aiwg/activity.log'), 'utf8');
    expect(log).not.toMatch(/private prompt|private é/);
    expect((await report()).sessions[0].peak_context_tokens).toBe(800);
  });

  it('never treats runtime cost units as USD, context tokens or usage', async () => {
    await conduct('mission', { runWorker: () => ({ output: 'answer', cost: 100 }) });
    expect((await report()).workers[0]).toMatchObject({ input_tokens: null, output_tokens: null, cost_usd: null, returned_summary_bytes: 6, result_used: null });
    expect((await report()).sessions[0].peak_context_tokens).toBeNull();
  });

  it('records thrown attempts and unavailable context as unknown', async () => {
    const ledger = await conduct('mission', { runWorker: () => { throw new Error('synthetic failure'); }, observeOrchestratorContext: () => { throw new Error('unavailable'); } });
    expect((await report()).workers).toHaveLength(1);
    expect((await report()).workers[0].returned_summary_bytes).toBeNull();
    expect((await report()).sessions[0].peak_context_tokens).toBeNull();
    expect(ledger.checkpoint.failed).toEqual(['worker']);
  });

  it.each(['mission', 'fleet'])('%s recovers the prior peak and attempts by session, without re-emitting carried workers', async kind => {
    const runWorker = () => ({ output: 'ok', events: [event] });
    const first = await conduct(kind, { runWorker, observeOrchestratorContext: () => 900 });
    const initial = await report();
    // Other sessions must never affect this session's peak or selected attempt.
    await runRoutedWorker({}, 'unrelated', runWorker, root, () => 9000);
    const carried = vi.fn();
    const second = await conduct(kind, { runWorker: carried, observeOrchestratorContext: () => 200 }, first);
    expect(carried).not.toHaveBeenCalled();
    const resumed = routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8'), 'session');
    expect(resumed.workers).toEqual(initial.workers);
    expect(resumed.sessions).toEqual([{ session_id: 'session', peak_context_tokens: 900 }]);
    expect(second).not.toHaveProperty('orchestrator_peak_context_tokens');
    expect(JSON.stringify(second)).not.toContain('aiwg-telemetry:');
  });

  it.each(['mission', 'fleet'])('%s retains failed attempts across resume and emits a distinct retry', async kind => {
    const first = await conduct(kind, { runWorker: () => { throw new Error('first attempt'); }, observeOrchestratorContext: () => 900 });
    const initial = await report();
    await conduct(kind, { runWorker: () => ({ output: 'ok', events: [event] }), observeOrchestratorContext: () => 200 }, first);
    const resumed = await report();
    expect(resumed.workers).toHaveLength(2);
    expect(resumed.workers[0]).toEqual(initial.workers[0]);
    expect(resumed.workers[1].id).not.toBe(initial.workers[0].id);
    expect(resumed.sessions).toEqual([{ session_id: 'session', peak_context_tokens: 900 }]);
  });

  it('records each loop body separately and leaves plan-only workers unmeasured', async () => {
    const planned = await new MissionConductor({ cwd: root }).conduct(plan, [executor]);
    expect(JSON.stringify(planned)).not.toContain('aiwg-telemetry:');
    await expect(readFile(join(root, '.aiwg/activity.log'))).rejects.toMatchObject({ code: 'ENOENT' });
    const runWorker = vi.fn(() => ({ output: 'summary' }));
    await new MissionConductor({ cwd: root, runWorker, verifyLoop: ({ iteration }) => ({ passed: iteration.iteration === 2, output: 'checked' }) }).conduct({ ...plan,
      cycles: [{ ...plan.cycles[0], loop: { version: 1, criterion: 'two checks', maxIterations: 3 } }] }, [executor]);
    expect(runWorker).toHaveBeenCalledTimes(2);
    expect((await report()).workers).toHaveLength(2);
    expect((await report()).workers.every(r => r.result_used === true)).toBe(true);
    expect(new Set((await report()).workers.map(r => r.id)).size).toBe(2);
  });

  it('records use only at selected, bound or host-observed consumption', async () => {
    await new MissionConductor({ cwd: root, runWorker: cycle => ({ output: cycle.id }), scoreOutput: c => c.cycleId === 'selected' ? 2 : 1 }).conduct({ ...plan,
      cycles: [...plan.cycles, { ...plan.cycles[0], id: 'selected' }] }, [executor]);
    expect((await report()).workers.map(r => r.result_used)).toEqual([null, true]);
    const route = { orchestrator: 'flow', workerId: 'flow:node', requested_tier: null, resolved_tier: 'standard', resolved_model: 'fixture/model' };
    const result = { workerResult: { worker: { summary: 'actual summary' }, execution: { observedModel: 'actual/model', usage: { quality: 'reported', inputTokens: 1, outputTokens: 2 } } } };
    expect(await runRoutedWorker({ routing: route }, 'flow', () => result, root)).toBe(result);
    await markLatestWorkerTelemetry('flow', 'flow:node', root);
    const bound = Object.freeze({ missionId: 'flow' });
    await completeConductorTelemetry(bound, root);
    expect(routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8'), 'flow').workers[0])
      .toMatchObject({ result_used: true, returned_summary_bytes: 14, observed_model: 'actual/model' });
  });

  it('leaves loop use unknown when failure prevents verifier consumption', async () => {
    const verifyLoop = vi.fn();
    await new MissionConductor({ cwd: root, runWorker: () => ({ output: 'candidate', workerResult: { execution: { status: 'failed' } } as any }), verifyLoop }).conduct({ ...plan,
      cycles: [{ ...plan.cycles[0], loop: { version: 1, criterion: 'verify', maxIterations: 1 } }] }, [executor]);
    expect(verifyLoop).not.toHaveBeenCalled();
    expect((await report()).workers[0].result_used).toBeNull();
  });

  it.each(['mission', 'flow', 'fleet'])('%s preserves exact ledger outcomes and errors with a throwing storage adapter', async kind => {
    const run = (fail: boolean) => conduct(kind, { runWorker: cycle => {
      if (fail) throw new Error('original worker failure');
      return { output: kind === 'flow' ? JSON.stringify(cycle.id === 'judge' ? { approved: true } : 'done') : 'ok', events: [event] };
    }, observeOrchestratorContext: () => 100, scoreOutput: () => 1 });
    const expectedSuccess = await run(false);
    const expectedFailure = await run(true);
    const fail = vi.fn().mockRejectedValue(new Error('private storage failure'));
    vi.spyOn(storage, 'resolveStorage').mockResolvedValue({ read: fail, append: fail, write: fail, list: fail, delete: fail });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect(await run(false)).toEqual(expectedSuccess);
    expect(await run(true)).toEqual(expectedFailure);
    expect(fail).toHaveBeenCalled();
    expect(stderr.mock.calls.flat().join('')).not.toContain('private storage failure');
  });

  it.each([undefined, null])('preserves a malformed worker result %s and a malformed observer without a telemetry error', async value => {
    expect(await runRoutedWorker({}, 'session', () => value, root, null as any)).toBe(value);
    expect(await runRoutedWorker({}, 'session', () => value, root, (() => ({})) as any)).toBe(value);
    const original = new Error('original');
    await expect(runRoutedWorker({}, 'session', () => { throw original; }, root, undefined)).rejects.toBe(original);
  });
});
