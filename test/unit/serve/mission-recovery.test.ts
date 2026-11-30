// Synthetic T-OG-04 retries and resume invalidation, with no external workers.
import { describe, expect, it, vi } from 'vitest';
import { MissionConductor, type MissionPlan, type MissionLedger, type RunWorker } from '../../../src/serve/mission-conductor.js';
import { cycleInputIdentity, recordMissionFailure, retryCycle } from '../../../src/serve/mission-recovery.js';
import { validateWorkerPayload } from '../../../src/mission-protocol/codecs.js';
import { resolveWorkerEffectiveHealth } from '../../../src/serve/worker-invocation.js';
import type { ExecutorRegistration } from '../../../src/serve/executor-registry.js';
vi.mock('../../../src/serve/cycle-delegation.js', () => ({ routeCycleWorker: async (_c: unknown, i: unknown) => i }));
const pool = [{ executorId: 'local', name: 'fake', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), registeredAt: '2026-01-01T00:00:00Z' }] as ExecutorRegistration[];
const health = resolveWorkerEffectiveHealth(undefined, { role: 'coding', effort: null, modelKey: 'openai/test',
  profileRef: 'fake', wallSeconds: 10, stepEnforcement: 'external' });
const authorizeRetry = (c: { id: string }) => ({ cycleId: c.id, previousAttemptId: 'owned',
  taskBindingDigest: `sha256:${'a'.repeat(64)}`, termination: 'confirmed' as const, health });
function plan(): MissionPlan {
  return { missionId: 'identities', goal: 'synthetic', completionCriterion: 'done',
    recoveryPolicy: { version: 1, inputIdentity: true, attemptHistory: true }, cycles: [
      { id: 'root', runtime: 'codex', prompt: 'root', dependsOn: [], inputs: { b: 2, a: 1 } },
      { id: 'left', runtime: 'codex', prompt: 'left', dependsOn: ['root'] },
      { id: 'right', runtime: 'codex', prompt: 'right', dependsOn: ['root'] },
      { id: 'join', runtime: 'codex', prompt: 'join', dependsOn: ['left', 'right'] },
      { id: 'other', runtime: 'codex', prompt: 'other', dependsOn: [] },
    ] };
}
function runner() {
  const calls: string[] = [];
  const runWorker: RunWorker = c => { calls.push(c.id); return { output: c.prompt, cost: 2 }; };
  return { calls, runWorker };
}
describe('T-OG-04 opt-in mission attempt history and identities (#4588)', () => {
  it('records stable identities, carries an unchanged diamond, and leaves the prior ledger immutable', async () => {
    const p = plan(), w = runner(), conductor = new MissionConductor(w);
    const first = await conductor.conduct(p, pool), bytes = JSON.stringify(first);
    expect(first.cycles.every(c => /^sha256:[a-f0-9]{64}$/.test(c.inputIdentity!))).toBe(true);
    p.cycles[0].inputs = { a: 1, b: 2 };
    w.calls.length = 0;
    const resumed = await conductor.conduct(p, pool, first);
    expect(w.calls).toEqual([]);
    expect(resumed.cycles).toEqual(first.cycles);
    expect(JSON.stringify(first)).toBe(bytes);
    expect(resumed.recovery!.details!.invalidated).toEqual([]);
  });
  it.each(['prompt', 'inputs', 'explicit', 'output'])('invalidates only descendants after an intermediate %s correction', async kind => {
    const p = plan(), w = runner(), conductor = new MissionConductor(w);
    const first = await conductor.conduct(p, pool);
    if (kind === 'prompt') p.cycles[1].prompt = 'corrected';
    if (kind === 'inputs') p.cycles[1].inputs = { correction: 1 };
    if (kind === 'explicit') p.recoveryPolicy!.corrections = ['left'];
    if (kind === 'output') first.cycles.find(c => c.cycleId === 'left')!.output = 'corrected externally';
    w.calls.length = 0;
    const resumed = await conductor.conduct(p, pool, first);
    const changed = kind === 'output' ? ['join'] : ['left', 'join'];
    expect(w.calls).toEqual(changed);
    expect(resumed.recovery!.details!.invalidated).toEqual(changed);
    expect(resumed.recovery!.details!.stale).toEqual([]);
    for (const id of ['root', 'right', 'other']) {
      expect(resumed.cycles.find(c => c.cycleId === id)).toEqual(first.cycles.find(c => c.cycleId === id));
    }
    expect(resumed.totalCost).toBe(10);
  });
  it('marks both diamond branches stale in plan-only resume and reruns them only with a worker', async () => {
    const p = plan(), w = runner(), first = await new MissionConductor(w).conduct(p, pool);
    p.cycles[0].prompt = 'corrected root';
    const stale = await new MissionConductor().conduct(p, pool, first);
    expect(stale.recovery!.details!.stale).toEqual(['root', 'left', 'right', 'join']);
    expect(stale.checkpoint.completed).toEqual(['other']);
    expect(stale.bestOutput).toBeUndefined();
    w.calls.length = 0;
    const done = await new MissionConductor(w).conduct(p, pool, stale);
    expect(w.calls).toEqual(['root', 'left', 'right', 'join']);
    expect(done.recovery!.details!.stale).toEqual([]);
  });
  it('preserves the diamond after an unrelated root update', async () => {
    const p = plan(), w = runner(), conductor = new MissionConductor(w), first = await conductor.conduct(p, pool);
    p.cycles[4].inputs = { update: true };
    w.calls.length = 0;
    const done = await conductor.conduct(p, pool, first);
    expect(w.calls).toEqual(['other']);
    expect(done.cycles.slice(0, 4)).toEqual(first.cycles.slice(0, 4));
  });
  it('passes bounded prior errors and verifier output in the retry prompt under the existing health evidence', async () => {
    const p = plan(), prompts: string[] = [], evidence: unknown[] = [];
    const authorize = vi.fn(authorizeRetry);
    const ledger = await new MissionConductor({ authorizeRetry: authorize, runWorker: (c, _e, i) => {
      if (c.id !== 'left') return { output: c.id };
      prompts.push(c.prompt); evidence.push(i.retry);
      if (prompts.length === 1) return { workerResult: { execution: { status: 'failed' },
        verification: { status: 'rejected', findings: ['x'.repeat(10000)] } } as any };
      return { output: 'fixed' };
    } }).conduct(p, pool);
    const history = ledger.recovery!.details!.history!.left;
    expect(history).toHaveLength(1);
    expect(history[0].priorError).toContain('adapter recorded worker failure');
    expect(history[0].verifierOutput).toHaveLength(4096);
    expect(prompts[1]).toContain(JSON.stringify(history));
    expect(authorize.mock.calls[0][0]).toMatchObject({ prompt: prompts[1] });
    expect(prompts[1].length).toBeLessThan(10000);
    expect(evidence[1]).toEqual(authorizeRetry({ id: 'left' }));
    expect(ledger.recovery!.retried).toEqual(['left']);
    expect(ledger.cycles.find(c => c.cycleId === 'left')!.inputIdentity).toBe(cycleInputIdentity(p.cycles[1], ledger.cycles));
  });
  it('retains history across resume and repeated failures without resetting the retry allowance', async () => {
    const p = plan(); p.recoveryPolicy = { version: 1, attemptHistory: true };
    const runWorker = vi.fn((c: { id: string }) => { if (c.id === 'left') throw new Error('bad'.repeat(2000)); return { output: c.id }; });
    const first = await new MissionConductor({ runWorker }).conduct(p, pool);
    expect(first.recovery!.details!.history!.left[0].priorError).toHaveLength(2048);
    const second = await new MissionConductor({ runWorker, authorizeRetry }).conduct(p, pool, first);
    expect(second.recovery!.details!.history!.left).toHaveLength(2);
    const count = runWorker.mock.calls.length;
    const third = await new MissionConductor({ runWorker, authorizeRetry }).conduct(p, pool, second);
    expect(runWorker).toHaveBeenCalledTimes(count);
    expect(third.recovery!.details!.history).toEqual(second.recovery!.details!.history);
    expect(third.checkpoint.blocked).toEqual(['join']);
  });
  it('bounds history to three entries and treats unusual cycle IDs as data', () => {
    const ledger = { recovery: { details: { version: 1, history: {} } } } as MissionLedger;
    for (let n = 0; n < 5; n++) recordMissionFailure(ledger, { cycleId: '__proto__', reason: `error-${n}` } as any);
    expect(ledger.recovery!.details!.history!.__proto__.map(a => a.attempt)).toEqual([3, 4, 5]);
    expect(retryCycle({ id: '__proto__', prompt: 'task', runtime: 'codex' }, ledger).prompt).toContain('error-4');
    expect(retryCycle({ id: 'constructor', prompt: 'task', runtime: 'codex' }, ledger).prompt).toBe('task');
    recordMissionFailure({} as MissionLedger, {} as any);
  });
  it.each(['version', 'unknown-field', 'no-dependencies', 'unknown-correction', 'no-resume', 'no-identity', 'remove', 'disable', 'bad-inputs', 'bad-details', 'bad-identity'])('rejects %s before dispatch', async kind => {
    const p = plan(), first = await new MissionConductor(runner()).conduct(p, pool), runWorker = vi.fn();
    let prior: MissionLedger | undefined = first;
    if (kind === 'version') (p.recoveryPolicy as any).version = 2;
    if (kind === 'unknown-field') (p.recoveryPolicy as any).engine = true;
    if (kind === 'no-dependencies') { for (const c of p.cycles) delete c.dependsOn; prior = undefined; }
    if (kind === 'unknown-correction') p.recoveryPolicy!.corrections = ['missing'];
    if (kind === 'no-resume') { p.recoveryPolicy!.corrections = ['left']; prior = undefined; }
    if (kind === 'no-identity') { p.recoveryPolicy = { version: 1, corrections: ['left'], attemptHistory: true }; delete first.recovery!.details!.stale; }
    if (kind === 'remove') delete p.recoveryPolicy;
    if (kind === 'disable') p.recoveryPolicy!.inputIdentity = false;
    if (kind === 'bad-inputs') (p.cycles[0] as any).inputs = { invalid: undefined };
    if (kind === 'bad-details') (first.recovery!.details as any).version = 2;
    if (kind === 'bad-identity') first.cycles[0].inputIdentity = 'bad';
    await expect(new MissionConductor({ runWorker }).conduct(p, pool, prior)).rejects.toThrow();
    expect(runWorker).not.toHaveBeenCalled();
  });
  it('enables history on an old failure and conservatively upgrades missing identities', async () => {
    const p = plan(); delete p.recoveryPolicy;
    const old = await new MissionConductor({ runWorker: c => {
      if (c.id === 'left') throw new Error('old failure'); return { output: c.id };
    } }).conduct(p, pool);
    p.recoveryPolicy = { version: 1, attemptHistory: true, inputIdentity: true };
    const w = runner(), done = await new MissionConductor({ ...w, authorizeRetry }).conduct(p, pool, old);
    expect(done.recovery!.details!.history!.left[0].priorError).toContain('old failure');
    expect(done.checkpoint.failed).toEqual([]);
    expect(w.calls).toEqual(['root', 'right', 'other', 'left', 'join']);
    expect(done.cycles.every(c => c.inputIdentity)).toBe(true);
  });
  it('retains failed stale tasks and their descendants without granting another retry', async () => {
    const p = plan(), first = await new MissionConductor(runner()).conduct(p, pool);
    p.cycles[1].prompt = 'correction';
    const runWorker = vi.fn((c: { id: string }) => { if (c.id === 'left') throw new Error('still broken'); return { output: c.id }; });
    const conductor = new MissionConductor({ runWorker, authorizeRetry });
    const failed = await conductor.conduct(p, pool, first);
    expect(failed.recovery!.details!.stale).toEqual(['left', 'join']);
    p.recoveryPolicy!.corrections = ['left'];
    const count = runWorker.mock.calls.length;
    const again = await conductor.conduct(p, pool, failed);
    expect(runWorker).toHaveBeenCalledTimes(count);
    expect(again.checkpoint.failed).toEqual(['left']);
    expect(again.recovery!.details!.history!.left).toHaveLength(2);
  });
  it('records routing failures and refuses retries without appending a brief', async () => {
    const p = plan(); p.cycles[0].runtime = 'absent';
    const denied = await new MissionConductor({ ...runner(), authorizeRetry: () => null }).conduct(p, pool);
    expect(denied.recovery!.details!.history!.root[0].priorError).toContain('no stack adapter');
    p.cycles[0].runtime = 'claude-code';
    const unassigned = await new MissionConductor(runner()).conduct(p, pool);
    expect(unassigned.recovery!.details!.history!.root[0].priorError).toContain('no connected executor');
  });
  it('keeps retry prompts unchanged when only identity tracking is enabled', async () => {
    const p = plan(); p.recoveryPolicy = { version: 1, inputIdentity: true };
    const prompts: string[] = [];
    const ledger = await new MissionConductor({ authorizeRetry, runWorker: c => {
      if (c.id === 'left') {
        prompts.push(c.prompt);
        if (prompts.length === 1) throw new Error('transient');
      }
      return { output: c.id };
    } }).conduct(p, pool);
    expect(prompts).toEqual(['left', 'left']);
    expect(ledger.recovery!.details!.history).toBeUndefined();
    expect(ledger.cycles.every(c => c.inputIdentity)).toBe(true);
  });
  it('upgrades an old failure whose cycle ID matches an object prototype key', async () => {
    const p = plan(); delete p.recoveryPolicy;
    p.cycles = [{ id: '__proto__', runtime: 'codex', prompt: 'root', dependsOn: [] }];
    const first = await new MissionConductor({ runWorker: () => { throw new Error('prototype failure'); } }).conduct(p, pool);
    p.recoveryPolicy = { version: 1, attemptHistory: true };
    const done = await new MissionConductor({ ...runner(), authorizeRetry }).conduct(p, pool, first);
    expect(Object.hasOwn(done.recovery!.details!.history!, '__proto__')).toBe(true);
    expect(done.recovery!.details!.history!.__proto__[0].priorError).toContain('prototype failure');
  });
  it('validates the registered schema definitions strictly', () => {
    expect(validateWorkerPayload('missionRecoveryPolicyV1', { version: 1 }).valid).toBe(true);
    expect(validateWorkerPayload('missionRecoveryDetailsV1', { version: 1, history: { a: Array(4).fill({ attempt: 1, priorError: 'x' }) } }).valid).toBe(false);
    expect(validateWorkerPayload('missionCycleInputsV1', { nested: [1, null, { a: true }] }).valid).toBe(true);
  });
});
