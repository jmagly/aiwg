// Offline growth batches exercise the existing dependency/recovery conductor, never a second engine.
import { describe, expect, it, vi } from 'vitest';
import { MissionConductor, type MissionPlan, type WorkerCycle } from '../../../src/serve/mission-conductor.js';
import { missionGrowthEvidence, type MissionGrowthEvaluation, type MissionGrowthDecision } from '../../../src/serve/mission-growth.js';
import { resolveWorkerEffectiveHealth } from '../../../src/serve/worker-invocation.js';
import { decodeMission, validateWorkerPayload } from '../../../src/mission-protocol/codecs.js';
import type { ExecutorRegistration } from '../../../src/serve/executor-registry.js';
import { readFileSync } from 'node:fs';
import { flowPlaybookToMission } from '../../../src/flow/playbook-contracts.js';
vi.mock('../../../src/serve/cycle-delegation.js', () => ({ routeCycleWorker: async (_c: unknown, invocation: unknown) => invocation }));
const pool = [{ executorId: 'local', name: 'fake', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), registeredAt: '2026-01-01T00:00:00Z' }] as ExecutorRegistration[];
const cycle = (id: string, dependsOn: string[] = []): WorkerCycle => ({ id, runtime: 'codex', prompt: id, dependsOn });
const plan = (): MissionPlan => ({ missionId: 'grow', goal: 'Find the answer', completionCriterion: 'Evidence is sufficient',
  growthPolicy: { version: 1, mode: 'evaluate-then-grow', taskCap: 8 }, cycles: [cycle('seed')] });
const decide = (input: MissionGrowthEvaluation, cycles: WorkerCycle[] = []): MissionGrowthDecision =>
  ({ version: 1, reason: cycles.length ? 'Follow the observed lead' : 'Evidence is sufficient', evidence: input.evidence, cycles });
const runWorker = (c: WorkerCycle) => ({ output: `evidence-${c.id}`, cost: 2 });

describe('T-OG-04 evaluate-then-grow mission planning (#4589)', () => {
  it('rejects a typed flow that also declares a growth policy before any worker runs', async () => {
    const projected = flowPlaybookToMission(JSON.parse(readFileSync('test/fixtures/mission-recovery/typed-flow.json', 'utf8')),
      step => ({ id: step.id, runtime: 'codex', prompt: step.id }));
    const typed: MissionPlan = { ...projected, growthPolicy: { version: 1, mode: 'evaluate-then-grow', taskCap: 8 } };
    const worker = vi.fn(runWorker);
    await expect(new MissionConductor({ runWorker: worker, evaluateGrowth: vi.fn() }).conduct(typed, pool))
      .rejects.toThrow(/MISSION_MODE_CONFLICT/);
    expect(worker).not.toHaveBeenCalled();
  });
  it('evaluates only after each completed batch and records immutable versioned evidence and tasks', async () => {
    const p = plan(), original = structuredClone(p), events: string[] = [];
    const evaluateGrowth = vi.fn((input: MissionGrowthEvaluation) => {
      events.push(`evaluate-${input.ledger.growth!.rounds}`);
      expect(input.ledger.checkpoint.completed).toEqual(input.plan.cycles.map(c => c.id));
      return decide(input, input.ledger.growth!.rounds ? [] : [cycle('left', ['seed']), cycle('right', ['seed']), cycle('join', ['left', 'right'])]);
    });
    const ledger = await new MissionConductor({ evaluateGrowth, runWorker: c => { events.push(c.id); return runWorker(c); } }).conduct(p, pool);
    expect(events).toEqual(['seed', 'evaluate-0', 'left', 'right', 'join', 'evaluate-1']);
    expect(ledger.growth).toMatchObject({ version: 1, maxRounds: 3, taskCap: 8, rounds: 1, status: 'complete' });
    expect(ledger.growth!.decisions.map(d => d.disposition)).toEqual(['appended', 'complete']);
    expect(ledger.growth!.decisions[0].evidence).toEqual([missionGrowthEvidence(ledger.cycles[0])]);
    expect(ledger.recovery!.dependencies.join).toEqual(['left', 'right']);
    expect(ledger.totalCost).toBe(8);
    expect(p).toEqual(original);
    expect(validateWorkerPayload('missionGrowthLedgerV1', ledger.growth).valid).toBe(true);
  });
  it('finishes without growth and does not require independent acceptance to evaluate observations', async () => {
    const evaluateGrowth = vi.fn(input => decide(input));
    const ledger = await new MissionConductor({ runWorker, evaluateGrowth }).conduct(plan(), pool);
    expect(ledger.growth).toMatchObject({ rounds: 0, status: 'complete' });
    expect(evaluateGrowth).toHaveBeenCalledTimes(1);
    expect(ledger.cycles).toHaveLength(1);
  });
  it.each(['rounds', 'tasks', 'initial'])('stops explicitly when the %s budget is exceeded', async kind => {
    const p = plan();
    if (kind === 'rounds') p.growthPolicy!.maxRounds = 1;
    if (kind === 'tasks') p.growthPolicy!.taskCap = 1;
    if (kind === 'initial') { p.growthPolicy!.taskCap = 1; p.cycles.push(cycle('extra')); }
    const evaluateGrowth = vi.fn(input => decide(input, [cycle(`next-${input.ledger.growth!.rounds}`, ['seed'])]));
    const worker = vi.fn(runWorker), conductor = new MissionConductor({ runWorker: worker, evaluateGrowth });
    const ledger = await conductor.conduct(p, pool);
    expect(ledger.growth!.status).toBe('budget-exhausted');
    expect(ledger.growth!.report).toMatch(/budget|cap/);
    expect(decodeMission(ledger, 'mission-ledger').value.status).toMatchObject({ state: 'incomplete', terminal: true });
    expect(worker).toHaveBeenCalledTimes(kind === 'rounds' ? 2 : kind === 'initial' ? 0 : 1);
    expect(evaluateGrowth).toHaveBeenCalledTimes(kind === 'rounds' ? 2 : kind === 'initial' ? 0 : 1);
    const count = evaluateGrowth.mock.calls.length;
    const again = await conductor.conduct(p, pool, ledger);
    expect(again.growth).toEqual(ledger.growth);
    expect(evaluateGrowth).toHaveBeenCalledTimes(count);
    expect(again.cycles).toEqual(ledger.cycles);
  });
  it('permits a no-growth decision at both exact budget boundaries', async () => {
    const p = plan(); p.growthPolicy = { ...p.growthPolicy!, maxRounds: 0, taskCap: 1 };
    const ledger = await new MissionConductor({ runWorker, evaluateGrowth: input => decide(input) }).conduct(p, pool);
    expect(ledger.growth!.status).toBe('complete');
  });
  it('fails an appended task, blocks only its descendants and drains the independent branch', async () => {
    const evaluateGrowth = vi.fn(input => decide(input, [cycle('bad', ['seed']), cycle('child', ['bad']), cycle('sibling', ['seed'])]));
    const ledger = await new MissionConductor({ evaluateGrowth, runWorker: c => {
      if (c.id === 'bad') throw new Error('injected failure'); return runWorker(c);
    } }).conduct(plan(), pool);
    expect(ledger.checkpoint).toMatchObject({ completed: ['seed', 'sibling'], failed: ['bad'], blocked: ['child'], pending: ['child'] });
    expect(ledger.growth!.status).toBe('blocked');
    expect(evaluateGrowth).toHaveBeenCalledTimes(1);
    expect(ledger.recovery!.cuts.at(-1)).toEqual({ failed: ['bad'], blocked: ['child'], preserved: ['seed', 'sibling'] });
  });
  it('retries an appended failure through the existing host gate and retains its attempt history', async () => {
    const p = plan(); p.recoveryPolicy = { version: 1, attemptHistory: true, inputIdentity: true };
    const prompts: string[] = [];
    const first = await new MissionConductor({ runWorker: c => {
      if (c.id === 'next') throw new Error('observed failure'); return runWorker(c);
    }, evaluateGrowth: input => decide(input, [cycle('next', ['seed']), cycle('child', ['next'])]) }).conduct(p, pool);
    const health = resolveWorkerEffectiveHealth(undefined, { role: 'coding', effort: null, modelKey: 'openai/test',
      profileRef: 'fake', wallSeconds: 10, stepEnforcement: 'external' });
    const authorizeRetry = vi.fn(c => ({ cycleId: c.id, previousAttemptId: 'owned-attempt',
      taskBindingDigest: `sha256:${'a'.repeat(64)}`, termination: 'confirmed' as const, health }));
    const done = await new MissionConductor({ authorizeRetry, runWorker: (c, _e, invocation) => {
      if (c.id === 'next') { prompts.push(c.prompt); expect(invocation.retry?.previousAttemptId).toBe('owned-attempt'); }
      return runWorker(c);
    }, evaluateGrowth: input => decide(input) }).conduct(p, pool, first);
    expect(authorizeRetry).toHaveBeenCalledTimes(1);
    expect(prompts[0]).toContain('observed failure');
    expect(done.recovery!.details!.history!.next).toHaveLength(1);
    expect(done.checkpoint.completed).toEqual(['seed', 'next', 'child']);
    expect(done.growth!.status).toBe('complete');
    expect(done.growth!.rounds).toBe(1);
  });
  it('bounds a continually growing evaluator at the default three rounds', async () => {
    const evaluateGrowth = vi.fn(input => decide(input, [cycle(`task-${input.ledger.growth!.rounds}`, ['seed'])]));
    const ledger = await new MissionConductor({ runWorker, evaluateGrowth }).conduct(plan(), pool);
    expect(evaluateGrowth).toHaveBeenCalledTimes(4);
    expect(ledger.growth).toMatchObject({ maxRounds: 3, rounds: 3, status: 'budget-exhausted' });
    expect(ledger.cycles).toHaveLength(4);
    expect(ledger.growth!.decisions).toHaveLength(4);
  });
  it('ignores the growth callback entirely without the opt-in policy', async () => {
    const p = plan(); delete p.growthPolicy;
    const evaluateGrowth = vi.fn();
    const legacy = await new MissionConductor({ runWorker }).conduct(p, pool);
    const actual = await new MissionConductor({ runWorker, evaluateGrowth }).conduct(p, pool);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(legacy));
    expect(evaluateGrowth).not.toHaveBeenCalled();
    expect(actual).not.toHaveProperty('growth');
  });
  it('resumes the recorded grown plan and keeps completed decisions without reevaluating', async () => {
    const evaluateGrowth = vi.fn(input => decide(input, input.ledger.growth!.rounds ? [] : [cycle('next', ['seed'])]));
    const worker = vi.fn(runWorker), conductor = new MissionConductor({ runWorker: worker, evaluateGrowth });
    const p = plan(), first = await conductor.conduct(p, pool), saved = structuredClone(first);
    const again = await conductor.conduct(p, pool, first);
    expect(worker).toHaveBeenCalledTimes(2);
    expect(evaluateGrowth).toHaveBeenCalledTimes(2);
    expect(again.growth).toEqual(first.growth);
    expect(again.cycles).toEqual(first.cycles);
    expect(first).toEqual(saved);
  });
  it('keeps evidence identities stable across JSON persistence for outputless results', async () => {
    const evaluateGrowth = vi.fn(input => decide(input));
    const worker = vi.fn(() => ({}));
    const conductor = new MissionConductor({ runWorker: worker, evaluateGrowth });
    const first = await conductor.conduct(plan(), pool);
    const restored = JSON.parse(JSON.stringify(first));
    expect(missionGrowthEvidence(restored.cycles[0])).toEqual(first.growth!.decisions[0].evidence[0]);
    const resumed = await conductor.conduct(plan(), pool, restored);
    expect(evaluateGrowth).toHaveBeenCalledTimes(1);
    expect(worker).toHaveBeenCalledTimes(1);
    expect(resumed.growth).toEqual(first.growth);
  });
  it('invalidates and reruns grown descendants through the existing input identity policy', async () => {
    const p = plan(); p.recoveryPolicy = { version: 1, attemptHistory: true, inputIdentity: true };
    const worker = vi.fn(runWorker), evaluateGrowth = vi.fn(input => decide(input, input.ledger.growth!.rounds ? [] : [cycle('next', ['seed'])]));
    const conductor = new MissionConductor({ runWorker: worker, evaluateGrowth });
    const first = await conductor.conduct(p, pool), saved = structuredClone(first);
    p.cycles[0].inputs = { corrected: true };
    const stale = await new MissionConductor().conduct(p, pool, first);
    expect(stale.recovery!.details!.stale).toEqual(['seed', 'next']);
    expect(stale.growth!.rounds).toBe(1);
    const done = await conductor.conduct(p, pool, stale);
    expect(worker.mock.calls.map(([c]) => c.id)).toEqual(['seed', 'next', 'seed', 'next']);
    expect(evaluateGrowth).toHaveBeenCalledTimes(3);
    expect(done.growth!.decisions).toHaveLength(3);
    expect(done.growth!.decisions[0]).toEqual(first.growth!.decisions[0]);
    expect(done.growth!.decisions.at(-1)!.evidence[0]).not.toEqual(first.growth!.decisions.at(-1)!.evidence[0]);
    expect(first).toEqual(saved);
  });
  it('does not evaluate in plan-only mode or complete pending tasks', async () => {
    const evaluateGrowth = vi.fn();
    const ledger = await new MissionConductor({ evaluateGrowth }).conduct(plan(), pool);
    expect(evaluateGrowth).not.toHaveBeenCalled();
    expect(ledger.growth!.status).toBe('pending');
    expect(decodeMission(ledger, 'mission-ledger').value.status.state).toBe('running');
    expect(ledger.checkpoint.pending).toEqual(['seed']);
  });
  it.each(['missing', 'throws'])('reports an unavailable evaluator (%s)', async kind => {
    const evaluateGrowth = kind === 'missing' ? undefined : () => { throw new Error('offline evaluator failed'); };
    const ledger = await new MissionConductor({ runWorker, evaluateGrowth }).conduct(plan(), pool);
    expect(ledger.growth!.status).toBe('evaluation-failed');
    expect(ledger.growth!.report).toMatch(/callback|evaluation failed/);
  });
  it('retains the original appended specs even if a host worker mutates its live cycle', async () => {
    const ledger = await new MissionConductor({ runWorker: c => {
      if (c.id === 'next') c.prompt = 'worker-local mutation';
      return runWorker(c);
    }, evaluateGrowth: input => decide(input, input.ledger.growth!.rounds ? [] : [cycle('next', ['seed'])]) }).conduct(plan(), pool);
    expect(ledger.growth!.decisions[0].cycles[0].prompt).toBe('next');
  });
  it('isolates callback mutation from the live plan and results', async () => {
    const ledger = await new MissionConductor({ runWorker, evaluateGrowth: input => {
      const decision = decide(input);
      input.ledger.cycles[0].output = 'tampered'; input.plan.cycles.length = 0;
      return decision;
    } }).conduct(plan(), pool);
    expect(ledger.cycles[0].output).toBe('evidence-seed');
  });
  it.each(['version', 'empty-evidence', 'stale-evidence', 'unknown-evidence', 'duplicate-evidence', 'duplicate-task', 'unknown-parent', 'cycle', 'no-edges', 'bad-prompt', 'graph'])('rejects invalid %s proposals atomically', async kind => {
    const worker = vi.fn(runWorker);
    const evaluateGrowth = (input: MissionGrowthEvaluation) => {
      const d = decide(input, [cycle('next', ['seed'])]);
      if (kind === 'version') (d as any).version = 2;
      if (kind === 'empty-evidence') d.evidence = [];
      if (kind === 'stale-evidence') d.evidence[0].resultDigest = `sha256:${'0'.repeat(64)}`;
      if (kind === 'unknown-evidence') d.evidence[0].cycleId = 'unknown';
      if (kind === 'duplicate-evidence') d.evidence.push(d.evidence[0]);
      if (kind === 'duplicate-task') d.cycles[0].id = 'seed';
      if (kind === 'unknown-parent') d.cycles[0].dependsOn = ['missing'];
      if (kind === 'cycle') d.cycles[0].dependsOn = ['next'];
      if (kind === 'no-edges') delete d.cycles[0].dependsOn;
      if (kind === 'bad-prompt') (d.cycles[0] as any).prompt = 4;
      if (kind === 'graph') (d.cycles[0] as any).graph = { nodeId: 'n' };
      return d;
    };
    await expect(new MissionConductor({ runWorker: worker, evaluateGrowth }).conduct(plan(), pool)).rejects.toThrow();
    expect(worker).toHaveBeenCalledTimes(1);
  });
  it.each(['policy-version', 'negative-rounds', 'fractional-cap', 'unknown-policy-field', 'no-dependencies', 'empty-seed'])('rejects invalid %s before dispatch', async kind => {
    const p = plan(), worker = vi.fn(runWorker);
    if (kind === 'policy-version') (p.growthPolicy as any).version = 2;
    if (kind === 'negative-rounds') p.growthPolicy!.maxRounds = -1;
    if (kind === 'fractional-cap') p.growthPolicy!.taskCap = 2.5;
    if (kind === 'unknown-policy-field') (p.growthPolicy as any).engine = 'other';
    if (kind === 'no-dependencies') delete p.cycles[0].dependsOn;
    if (kind === 'empty-seed') p.cycles = [];
    await expect(new MissionConductor({ runWorker: worker }).conduct(p, pool)).rejects.toThrow();
    expect(worker).not.toHaveBeenCalled();
  });
  it.each(['remove', 'budget', 'version', 'rounds', 'extra-task', 'duplicate-seed', 'remove-seed', 'legacy'])('rejects inconsistent %s resumes', async kind => {
    const p = plan(), conductor = new MissionConductor({ runWorker, evaluateGrowth: input => decide(input) });
    const first = await conductor.conduct(p, pool);
    if (kind === 'remove') delete p.growthPolicy;
    if (kind === 'budget') p.growthPolicy!.taskCap++;
    if (kind === 'version') (first.growth as any).version = 2;
    if (kind === 'rounds') first.growth!.rounds++;
    if (kind === 'extra-task') p.cycles.push(cycle('extra'));
    if (kind === 'duplicate-seed') p.cycles.push(cycle('seed'));
    if (kind === 'remove-seed') p.cycles = [];
    if (kind === 'legacy') delete first.growth;
    await expect(conductor.conduct(p, pool, first)).rejects.toThrow();
  });
});
