// Synthetic dependency cuts exercise the existing conductor and resume ledger.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { MissionConductor, type MissionPlan, type RunWorker } from '../../../src/serve/mission-conductor.js';
import type { MissionRetryEvidence } from '../../../src/serve/mission-dependencies.js';
import type { ExecutorRegistration } from '../../../src/serve/executor-registry.js';
import { resolveWorkerEffectiveHealth } from '../../../src/serve/worker-invocation.js';
vi.mock('../../../src/serve/cycle-delegation.js', () => ({ routeCycleWorker: async (_c: unknown, invocation: unknown) => invocation }));
const fixtures = JSON.parse(readFileSync('test/fixtures/mission-recovery/missions.json', 'utf8'));
const plan = (name = 'transient'): MissionPlan => structuredClone(fixtures[name]);
const pool = [{ executorId: 'local', name: 'fake', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), registeredAt: '2026-01-01T00:00:00Z' }] as ExecutorRegistration[];
const health = resolveWorkerEffectiveHealth(undefined, { role: 'coding', effort: null, modelKey: 'openai/test',
  profileRef: 'fake', wallSeconds: 10, stepEnforcement: 'external' });
const evidence = (cycleId: string): MissionRetryEvidence => ({ cycleId, previousAttemptId: 'owned-attempt',
  taskBindingDigest: `sha256:${'a'.repeat(64)}`, termination: 'confirmed', health });
function worker(fails: Record<string, number>) {
  const calls: string[] = [], attempts = new Map<string, number>();
  const runWorker: RunWorker = (cycle, _executor, invocation) => {
    calls.push(cycle.id);
    const attempt = (attempts.get(cycle.id) ?? 0) + 1; attempts.set(cycle.id, attempt);
    if (attempt > 1) expect(invocation.retry).toEqual(evidence(cycle.id));
    if (attempt <= (fails[cycle.id] ?? 0)) throw new Error('injected');
    return { output: `result-${cycle.id}`, cost: 3 };
  };
  return { runWorker, calls };
}
const authorizeRetry = (cycle: { id: string }) => evidence(cycle.id);
describe('T-OG-04 dependency-aware selective mission recovery (#4558)', () => {
  it('drains independent siblings, retries transient failure, then releases descendants', async () => {
    const w = worker({ failed: 1 });
    const ledger = await new MissionConductor({ ...w, authorizeRetry }).conduct(plan(), pool);
    expect(w.calls).toEqual(['failed', 'sibling', 'failed', 'child']);
    expect(ledger.recovery!.cuts[0]).toEqual({ failed: ['failed'], blocked: ['child'], preserved: ['sibling'] });
    expect(ledger.checkpoint).toEqual({ completed: ['sibling', 'failed', 'child'], failed: [], pending: [],
      blocked: [], preserved: ['sibling', 'failed', 'child'] });
    expect(ledger.totalCost).toBe(9);
    expect(ledger.cycles.map(c => c.cycleId)).toEqual(['sibling', 'failed', 'child']);
  });
  it('escalates repeated failures and does not retry again across resume', async () => {
    const w = worker({ failed: Infinity });
    const conductor = new MissionConductor({ ...w, authorizeRetry });
    const first = await conductor.conduct(plan('repeated'), pool);
    expect(w.calls).toEqual(['failed', 'sibling', 'failed']);
    expect(first.checkpoint).toMatchObject({ completed: ['sibling'], failed: ['failed'], blocked: ['child'], pending: ['child'] });
    const resumed = await conductor.conduct(plan('repeated'), pool, first);
    expect(w.calls).toEqual(['failed', 'sibling', 'failed']);
    expect(resumed.checkpoint).toEqual(first.checkpoint);
    expect(resumed.recovery!.retried).toEqual(['failed']);
  });
  it('preserves a diamond branch and releases its join only after recovery', async () => {
    const w = worker({ left: 1 });
    const ledger = await new MissionConductor({ ...w, authorizeRetry }).conduct(plan('diamond'), pool);
    expect(w.calls).toEqual(['root', 'left', 'right', 'left', 'join']);
    expect(ledger.recovery!.cuts[0]).toEqual({ failed: ['left'], blocked: ['join'], preserved: ['root', 'right'] });
    expect(ledger.totalCost).toBe(12);
  });
  it('runs an out-of-order happy path in dependency order without requesting retries', async () => {
    const w = worker({}), authorize = vi.fn(authorizeRetry);
    const ledger = await new MissionConductor({ ...w, authorizeRetry: authorize }).conduct(plan('diamond'), pool);
    expect(w.calls).toEqual(['root', 'left', 'right', 'join']);
    expect(authorize).not.toHaveBeenCalled();
    expect(ledger.checkpoint.failed).toEqual([]);
  });
  it('preserves completed outputs and costs when recovery is authorized on resume', async () => {
    const w = worker({ failed: 1 });
    const first = await new MissionConductor(w).conduct(plan(), pool);
    const sibling = first.cycles.find(c => c.cycleId === 'sibling');
    const ledger = await new MissionConductor({ ...w, authorizeRetry }).conduct(plan(), pool, first);
    expect(w.calls).toEqual(['failed', 'sibling', 'failed', 'child']);
    expect(ledger.cycles.find(c => c.cycleId === 'sibling')).toEqual(sibling);
    expect(ledger.recovery!.cuts).toEqual(expect.arrayContaining(first.recovery!.cuts));
    expect(ledger.totalCost).toBe(9);
  });
  it.each(['missing', 'wrong-cycle', 'uncertain', 'unbound', 'no-health', 'no-attempt', 'exhausted', 'throws'])('refuses %s retry evidence', async kind => {
    const w = worker({ failed: 1 });
    const authorize = () => {
      if (kind === 'throws') throw new Error('budget exhausted');
      if (kind === 'missing' || kind === 'exhausted') return null;
      const e = evidence('failed');
      if (kind === 'wrong-cycle') e.cycleId = 'sibling';
      if (kind === 'uncertain') (e as any).termination = 'uncertain';
      if (kind === 'unbound') e.taskBindingDigest = 'invalid';
      if (kind === 'no-attempt') e.previousAttemptId = '';
      if (kind === 'no-health') (e as any).health = {};
      return e;
    };
    const ledger = await new MissionConductor({ ...w, authorizeRetry: authorize }).conduct(plan(), pool);
    expect(w.calls).toEqual(['failed', 'sibling']);
    expect(ledger.checkpoint.blocked).toEqual(['child']);
  });
  it.each(['unknown', 'self', 'cycle', 'duplicate', 'duplicate-edge', 'invalid-array'])('rejects %s dependency declarations before dispatch', async kind => {
    const p = plan(), runWorker = vi.fn();
    if (kind === 'unknown') p.cycles[0].dependsOn = ['missing'];
    if (kind === 'self') p.cycles[0].dependsOn = ['failed'];
    if (kind === 'cycle') p.cycles[0].dependsOn = ['child'];
    if (kind === 'duplicate') p.cycles[1].id = 'failed';
    if (kind === 'duplicate-edge') p.cycles[1].dependsOn = ['failed', 'failed'];
    if (kind === 'invalid-array') (p.cycles[0] as any).dependsOn = 'failed';
    await expect(new MissionConductor({ runWorker }).conduct(p, pool)).rejects.toThrow(/dependenc|Dependency/);
    expect(runWorker).not.toHaveBeenCalled();
  });
  it('keeps descendants pending in plan-only mode and blocks descendants of routing failures', async () => {
    const planned = await new MissionConductor().conduct(plan(), pool);
    expect(planned.checkpoint.pending).toEqual(['failed', 'child', 'sibling']);
    expect(planned.checkpoint.blocked).toEqual([]);
    expect(planned.cycles.map(c => c.cycleId)).toEqual(['failed', 'sibling']);
    for (const runtime of ['missing', 'claude-code']) {
      const p = plan(); p.cycles[0].runtime = runtime;
      const failed = await new MissionConductor({ runWorker: () => ({ output: 'ok' }) }).conduct(p, pool);
      expect(failed.checkpoint).toMatchObject({ completed: ['sibling'], failed: ['failed'], blocked: ['child'] });
    }
  });
  it('retries a descendant that first fails after its parent recovers', async () => {
    const w = worker({ failed: 1, child: 1 });
    const ledger = await new MissionConductor({ ...w, authorizeRetry }).conduct(plan(), pool);
    expect(w.calls).toEqual(['failed', 'sibling', 'failed', 'child', 'child']);
    expect(ledger.checkpoint.failed).toEqual([]);
  });
  it('treats an adapter-reported failure as failed and blocks its descendants', async () => {
    const ledger = await new MissionConductor({ runWorker: cycle => cycle.id === 'failed'
      ? { workerResult: { execution: { status: 'failed' } } as any }
      : { output: 'independent', cost: 1 } }).conduct(plan(), pool);
    expect(ledger.checkpoint).toMatchObject({ completed: ['sibling'], failed: ['failed'], blocked: ['child'] });
    expect(ledger.cycles.find(c => c.cycleId === 'failed')!.reason).toContain('adapter recorded worker failure');
  });
  it('retains retry evidence in the ledger and does not authorize retries in plan-only mode', async () => {
    const w = worker({ failed: 1 });
    const first = await new MissionConductor(w).conduct(plan(), pool);
    const authorize = vi.fn(authorizeRetry);
    const planned = await new MissionConductor({ authorizeRetry: authorize }).conduct(plan(), pool, first);
    expect(authorize).not.toHaveBeenCalled();
    expect(planned.checkpoint.failed).toEqual(['failed']);
    const recovered = await new MissionConductor({ ...w, authorizeRetry }).conduct(plan(), pool, first);
    expect(recovered.recovery!.attempts).toEqual([evidence('failed')]);
    const resumed = await new MissionConductor(w).conduct(plan(), pool, recovered);
    expect(resumed.recovery!.attempts).toEqual(recovered.recovery!.attempts);
  });
  it('blocks transitive descendants while completing an independent root', async () => {
    const p = plan('diamond');
    p.cycles.push({ id: 'independent', runtime: 'codex', prompt: 'local fixture' });
    const w = worker({ root: Infinity });
    const ledger = await new MissionConductor(w).conduct(p, pool);
    expect(w.calls).toEqual(['root', 'independent']);
    expect(ledger.recovery!.cuts[0]).toEqual({ failed: ['root'], blocked: ['left', 'right', 'join'], preserved: ['independent'] });
  });
  it('records multiple failed ancestors and their shared descendants', async () => {
    const w = worker({ left: Infinity, right: Infinity });
    const ledger = await new MissionConductor(w).conduct(plan('diamond'), pool);
    expect(ledger.recovery!.cuts[0]).toEqual({ failed: ['left', 'right'], blocked: ['join'], preserved: ['root'] });
  });
  it.each(['remove', 'change', 'identity', 'missing-result', 'broken-parent', 'legacy'])('refuses %s checkpoint drift', async kind => {
    const p = plan(), first = await new MissionConductor(worker({})).conduct(p, pool);
    if (kind === 'remove') for (const c of p.cycles) delete c.dependsOn;
    if (kind === 'change') p.cycles[1].dependsOn = ['sibling'];
    if (kind === 'identity') p.missionId = 'other';
    if (kind === 'missing-result') first.cycles = [];
    if (kind === 'broken-parent') first.checkpoint.completed = ['child'];
    if (kind === 'legacy') delete first.recovery;
    await expect(new MissionConductor().conduct(p, pool, first)).rejects.toThrow(/dependenc|checkpoint/);
  });
});
