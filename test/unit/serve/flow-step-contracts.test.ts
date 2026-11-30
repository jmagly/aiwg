// Synthetic typed-flow dispatch, using the existing conductor and ledger fixtures.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { MissionConductor, type MissionPlan, type RunWorker } from '../../../src/serve/mission-conductor.js';
import { flowPlaybookToMission } from '../../../src/flow/playbook-contracts.js';
import { summarizeMissionLedger } from '../../../src/serve/mission-summary.js';
import type { ExecutorRegistration } from '../../../src/serve/executor-registry.js';
vi.mock('../../../src/serve/cycle-delegation.js', () => ({ routeCycleWorker: async (_c: unknown, invocation: unknown) => invocation }));
const fixture = () => JSON.parse(readFileSync('test/fixtures/mission-recovery/typed-flow.json', 'utf8'));
const plan = (): MissionPlan => flowPlaybookToMission(fixture(), step => ({ id: step.id, runtime: 'codex', prompt: step.id }));
const pool = [{ executorId: 'local', name: 'fake', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), registeredAt: '2026-01-01T00:00:00Z' }] as ExecutorRegistration[];
const runWorker: RunWorker = (c, _e, invocation) => {
  if (c.id === 'publish') expect(invocation.stepInputs).toEqual({ approved: true });
  return { output: JSON.stringify(c.id === 'judge' ? { approved: true } : 'done'), cost: 2 };
};
const conduct = (p = plan(), w: RunWorker = runWorker) => new MissionConductor({ runWorker: w }).conduct(p, pool);

describe('T-OG-04 opt-in step contracts and runtime routing (#4590)', () => {
  it('selects the conditional happy path and reports three separate measures', async () => {
    const ledger = await conduct();
    expect(ledger.cycles.map(c => c.cycleId)).toEqual(['judge', 'publish']);
    expect(ledger.flowRouting!.completion).toEqual({ terminalOutcome: 'success',
      requiredStepCoverage: { visited: 2, total: 2, ratio: 1 }, strictCompletion: true });
    expect(summarizeMissionLedger(ledger).flowCompletion).toEqual(ledger.flowRouting!.completion);
    expect(ledger.totalCost).toBe(4);
    expect(JSON.stringify(ledger, null, 2) + '\n').toBe(readFileSync('test/fixtures/mission-recovery/typed-flow-ledger.json', 'utf8'));
  });
  it('keeps terminal success distinct from bypassing a required step', async () => {
    const p = structuredClone(plan());
    p.cycles[2].contract!.required = true;
    const ledger = await conduct(p);
    expect(ledger.flowRouting!.completion).toEqual({ terminalOutcome: 'success',
      requiredStepCoverage: { visited: 2, total: 3, ratio: 2 / 3 }, strictCompletion: false });
  });
  it('takes the other conditional successor and retains terminal failure', async () => {
    const ledger = await conduct(plan(), c => ({ output: JSON.stringify(c.id === 'judge' ? { approved: false } : 'rejected') }));
    expect(ledger.cycles.map(c => c.cycleId)).toEqual(['judge', 'reject']);
    expect(ledger.flowRouting!.completion.terminalOutcome).toBe('failure');
    expect(ledger.flowRouting!.completion.strictCompletion).toBe(false);
  });
  it.each(['invalid-json', 'wrong-type', 'missing', 'extra'])('rejects %s output before routing', async kind => {
    const outputs: Record<string, string | undefined> = { 'invalid-json': 'not JSON', 'wrong-type': '{"approved":"yes"}',
      missing: undefined, extra: '{"approved":true,"next":"rogue"}' };
    const calls: string[] = [];
    const ledger = await conduct(plan(), c => { calls.push(c.id); return { output: outputs[kind], cost: 3 }; });
    expect(calls).toEqual(['judge']);
    expect(ledger.cycles[0].reason).toContain('FLOW_INVALID_OUTPUT');
    expect(ledger.totalCost).toBe(3);
    expect(ledger.flowRouting!.completion.strictCompletion).toBe(false);
  });
  it.each(['reject', 'rogue'])('rejects an adapter-requested transition to %s', async nextStep => {
    const ledger = await conduct(plan(), () => ({ output: '{"approved":true}', nextStep }));
    expect(ledger.cycles).toHaveLength(1);
    expect(ledger.cycles[0].reason).toContain('FLOW_DISALLOWED_TRANSITION');
    expect(ledger.checkpoint.failed).toEqual(['judge']);
  });
  it('accepts an adapter echo of the runtime-selected successor', async () => {
    const ledger = await conduct(plan(), (c, e, i) => c.id === 'judge'
      ? { output: '{"approved":true}', nextStep: 'publish' } : runWorker(c, e, i));
    expect(ledger.flowRouting!.completion.strictCompletion).toBe(true);
  });
  it.each(['no-match', 'ambiguous'])('fails closed for %s conditions', async kind => {
    const p = structuredClone(plan());
    p.cycles[0].allowed_successors![1].when!.equals = true;
    const ledger = await conduct(p, () => ({ output: JSON.stringify({ approved: kind === 'ambiguous' }) }));
    expect(ledger.cycles[0].reason).toContain('FLOW_ROUTE_UNRESOLVED');
    expect(ledger.cycles).toHaveLength(1);
  });
  it.each(['literal', 'missing-output', 'duplicate', 'no-source'])('rejects %s input before dispatch', async kind => {
    const p = structuredClone(plan()), calls: string[] = [];
    if (kind === 'literal') p.cycles[1].inputBindings = [{ name: 'approved', value: false }];
    if (kind === 'missing-output') p.cycles[1].inputBindings![0].from = 'judge.absent';
    if (kind === 'duplicate') p.cycles[1].inputBindings!.push(p.cycles[1].inputBindings![0]);
    if (kind === 'no-source') p.cycles[1].inputBindings = [{ name: 'approved' }];
    const ledger = await conduct(p, (c, e, i) => { calls.push(c.id); return runWorker(c, e, i); });
    expect(calls).toEqual(['judge']);
    expect(ledger.cycles[1].reason).toContain('FLOW_INVALID_INPUT');
  });
  it.each(['unknown', 'duplicate-id', 'duplicate-edge', 'version', 'no-opt-in', 'no-contract', 'no-successors', 'empty', 'schema', 'dependency', 'terminal'])('rejects %s declarations before dispatch', async kind => {
    const p = structuredClone(plan()), worker = vi.fn(runWorker);
    if (kind === 'unknown') p.cycles[0].allowed_successors![0].step = 'missing';
    if (kind === 'duplicate-id') p.cycles[1].id = 'judge';
    if (kind === 'duplicate-edge') p.cycles[0].allowed_successors!.push(p.cycles[0].allowed_successors![0]);
    if (kind === 'version') (p.flowRouting as any).version = 2;
    if (kind === 'no-opt-in') delete p.flowRouting;
    if (kind === 'no-contract') delete p.cycles[0].contract;
    if (kind === 'no-successors') delete p.cycles[0].allowed_successors;
    if (kind === 'empty') p.cycles[0].allowed_successors = [];
    if (kind === 'schema') p.cycles[0].contract!.outputs = { $ref: 'https://invalid.example/schema' };
    if (kind === 'dependency') p.cycles[0].dependsOn = ['judge'];
    if (kind === 'terminal') (p.cycles[0] as any).terminal_outcome = 'unknown';
    await expect(conduct(p, worker)).rejects.toThrow('FLOW_CONTRACT_INVALID');
    expect(worker).not.toHaveBeenCalled();
  });
  it('honors existing prerequisites without dispatching an undeclared detour', async () => {
    const p = structuredClone(plan()); p.cycles[1].dependsOn = ['judge'];
    expect((await conduct(p)).flowRouting!.completion.strictCompletion).toBe(true);
    p.cycles[1].dependsOn = ['reject'];
    const ledger = await conduct(p);
    expect(ledger.cycles[1].reason).toContain('FLOW_INVALID_INPUT');
    expect(ledger.checkpoint.failed).toEqual(['publish']);
  });
  it('runs a declared loop and stops at its transition ceiling', async () => {
    const p = structuredClone(plan());
    p.cycles[0].allowed_successors = [{ step: 'judge' }];
    p.flowRouting!.maxTransitions = 2;
    const ledger = await conduct(p);
    expect(ledger.cycles.map(c => c.cycleId)).toEqual(['judge', 'judge', 'judge']);
    expect(ledger.cycles[2].reason).toContain('FLOW_TRANSITION_LIMIT');
    expect(ledger.totalCost).toBe(4);
    expect(ledger.flowRouting!.completion.terminalOutcome).toBe('failure');
  });
  it('resumes successful repeated visits with their outputs and costs preserved', async () => {
    const p = structuredClone(plan());
    p.cycles[0].allowed_successors![1] = { step: 'judge', when: { output: '/approved', equals: false } };
    let calls = 0;
    const first = await conduct(p, (c, e, i) => c.id === 'judge'
      ? { output: JSON.stringify({ approved: ++calls === 2 }), cost: 2 } : runWorker(c, e, i));
    const worker = vi.fn(runWorker);
    const resumed = await new MissionConductor({ runWorker: worker }).conduct(p, pool, first);
    expect(worker).not.toHaveBeenCalled();
    expect(resumed.cycles).toEqual(first.cycles);
    expect(resumed.totalCost).toBe(6);
    expect(resumed.flowRouting).toEqual(first.flowRouting);
  });
  it('keeps plan-only execution pending with no claimed coverage or strict completion', async () => {
    const ledger = await new MissionConductor().conduct(plan(), pool);
    expect(ledger.cycles.map(c => c.cycleId)).toEqual(['judge']);
    expect(ledger.flowRouting!.completion).toEqual({ terminalOutcome: 'pending',
      requiredStepCoverage: { visited: 0, total: 2, ratio: 0 }, strictCompletion: false });
  });
  it.each(['change', 'remove', 'legacy', 'identity', 'corrupt-output', 'visit-order'])('refuses %s resume drift', async kind => {
    const p = structuredClone(plan()), first = await conduct(p);
    if (kind === 'change') p.cycles[0].prompt = 'changed';
    if (kind === 'remove') { delete p.flowRouting; for (const c of p.cycles) { delete c.contract; delete c.allowed_successors; delete c.terminal_outcome; } }
    if (kind === 'legacy') delete first.flowRouting;
    if (kind === 'identity') first.missionId = 'other';
    if (kind === 'corrupt-output') first.cycles[0].output = 'invalid';
    if (kind === 'visit-order') first.cycles.reverse();
    await expect(new MissionConductor({ runWorker }).conduct(p, pool, first)).rejects.toThrow(/FLOW_RESUME_DRIFT|FLOW_INVALID_OUTPUT/);
  });
  it('freezes the caller declaration before an awaited worker can change routing', async () => {
    const p = structuredClone(plan());
    const ledger = await conduct(p, (c, e, i) => {
      p.cycles[0].allowed_successors![0].step = 'rogue';
      expect(Object.isFrozen(c.allowed_successors)).toBe(true);
      return runWorker(c, e, i);
    });
    expect(ledger.cycles.map(c => c.cycleId)).toEqual(['judge', 'publish']);
  });
  it('treats failed adapter execution as failure even with valid JSON output', async () => {
    const ledger = await conduct(plan(), () => ({ output: '{"approved":true}', workerResult: { execution: { status: 'failed' } } as any }));
    expect(ledger.cycles[0].reason).toContain('FLOW_STEP_FAILED');
    expect(ledger.cycles).toHaveLength(1);
  });
  it.each(['unknown-runtime', 'no-executor'])('records %s failures without dispatch', async kind => {
    const p = structuredClone(plan()); p.cycles[0].runtime = kind === 'unknown-runtime' ? 'absent' : 'claude-code';
    const worker = vi.fn(runWorker), ledger = await conduct(p, worker);
    expect(worker).not.toHaveBeenCalled();
    expect(ledger.flowRouting!.completion.terminalOutcome).toBe('failure');
  });
});
