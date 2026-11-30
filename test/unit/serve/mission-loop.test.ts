// Synthetic node-local loops exercise the existing conductor, cuts, growth and typed routing.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { harness } from '../effects/helpers.js';
import { payloadDigest } from '../../../src/effects/index.js';
import { MissionConductor, type MissionPlan, type RunWorker } from '../../../src/serve/mission-conductor.js';
import { MissionLoopError, runMissionLoop, type VerifyMissionLoop } from '../../../src/serve/mission-loop.js';
import { resolveWorkerEffectiveHealth } from '../../../src/serve/worker-invocation.js';
import type { ExecutorRegistration } from '../../../src/serve/executor-registry.js';
vi.mock('../../../src/serve/cycle-delegation.js', () => ({ routeCycleWorker: async (_c: unknown, i: unknown) => i }));
const pool = [{ executorId: 'local', name: 'fake', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), registeredAt: '2026-01-01T00:00:00Z' }] as ExecutorRegistration[];
const definition = { version: 1 as const, criterion: 'local check passes', maxIterations: 3 };
const plan = (): MissionPlan => ({ missionId: 'local-loop', goal: 'synthetic', completionCriterion: 'done', cycles: [
  { id: 'body', runtime: 'codex', prompt: 'fix', dependsOn: [], loop: { ...definition } },
  { id: 'child', runtime: 'codex', prompt: 'consume', dependsOn: ['body'] },
  { id: 'sibling', runtime: 'codex', prompt: 'independent', dependsOn: [] },
] });
const runWorker: RunWorker = (c, _e, i) => ({ output: `${c.id}-${i.loop?.iteration ?? 1}`, cost: 2 });
const pass: VerifyMissionLoop = () => ({ passed: true, output: 'verified' });
const fail: VerifyMissionLoop = ({ iteration }) => ({ passed: false, output: `check failed ${iteration.iteration}` });
const health = resolveWorkerEffectiveHealth(undefined, { role: 'coding', effort: null, modelKey: 'openai/test',
  profileRef: 'fake', wallSeconds: 10, stepEnforcement: 'external' });
const authorizeRetry = (c: { id: string }) => ({ cycleId: c.id, previousAttemptId: 'owned',
  taskBindingDigest: `sha256:${'a'.repeat(64)}`, termination: 'confirmed' as const, health });

describe('T-OG-04 bounded Ralph bodies (#4591)', () => {
  it.each([1, 2, 3])('stops when the criterion passes at iteration %s, with one node result', async success => {
    const calls: string[] = [], verify = vi.fn<VerifyMissionLoop>(({ iteration }) => ({
      passed: iteration.iteration === success, output: `check ${iteration.iteration}` }));
    const ledger = await new MissionConductor({ verifyLoop: verify, runWorker: (c, e, i) => {
      calls.push(c.id); if (i.loop?.iteration === 2) expect(i.loop.previousVerifierOutput).toBe('check 1');
      return runWorker(c, e, i);
    } }).conduct(plan(), pool);
    expect(calls).toEqual([...Array(success).fill('body'), 'child', 'sibling']);
    expect(ledger.cycles).toHaveLength(3);
    expect(ledger.cycles[0].loop).toEqual({ ...definition, iterations: success, status: 'passed', lastVerifierOutput: `check ${success}` });
    expect(ledger.totalCost).toBe(2 * (success + 2));
    expect(ledger.checkpoint.failed).toEqual([]);
  });
  it('exhausts only the body and blocks descendants, retaining last output and full spend', async () => {
    const worker = vi.fn(runWorker), p = plan();
    p.cycles.push({ id: 'grandchild', runtime: 'codex', prompt: 'join', dependsOn: ['child', 'sibling'] });
    const ledger = await new MissionConductor({ runWorker: worker, verifyLoop: fail }).conduct(p, pool);
    expect(worker.mock.calls.map(([c]) => c.id)).toEqual(['body', 'body', 'body', 'sibling']);
    expect(ledger.checkpoint).toMatchObject({ completed: ['sibling'], failed: ['body'], blocked: ['child', 'grandchild'] });
    expect(ledger.cycles[0]).toMatchObject({ output: 'body-3', cost: 6, reason: expect.stringContaining('MISSION_LOOP_EXHAUSTED'),
      loop: { status: 'exhausted', iterations: 3, lastVerifierOutput: 'check failed 3' } });
    expect(ledger.recovery!.cuts[0]).toEqual({ failed: ['body'], blocked: ['child', 'grandchild'], preserved: ['sibling'] });
    expect(ledger.totalCost).toBe(8);
  });
  it('retains failed body spend on resume, including an authorized retry', async () => {
    const p = plan(), first = await new MissionConductor({ runWorker, verifyLoop: fail }).conduct(p, pool);
    const worker = vi.fn(runWorker);
    const carried = await new MissionConductor({ runWorker: worker, verifyLoop: pass }).conduct(p, pool, first);
    expect(worker).not.toHaveBeenCalled();
    expect(carried.cycles).toEqual(first.cycles);
    expect(carried.totalCost).toBe(8);
    const retried = await new MissionConductor({ runWorker: worker, verifyLoop: pass, authorizeRetry }).conduct(p, pool, first);
    expect(worker.mock.calls.map(([c]) => c.id)).toEqual(['body', 'child']);
    expect(retried.totalCost).toBe(12);
    expect(retried.checkpoint.failed).toEqual([]);
  });
  it('uses the existing authorized retry cut with verifier history and preserves siblings', async () => {
    const p = plan(); p.recoveryPolicy = { version: 1, attemptHistory: true };
    let checks = 0;
    const calls: string[] = [];
    const ledger = await new MissionConductor({ authorizeRetry, verifyLoop: () => ({ passed: ++checks > 3, output: 'last check' }),
      runWorker: (c, e, i) => {
        calls.push(c.id);
        if (i.retry) { expect(i.loop!.iteration).toBe(1); expect(c.prompt).toContain('last check'); }
        return runWorker(c, e, i);
      } }).conduct(p, pool);
    expect(calls).toEqual(['body', 'body', 'body', 'sibling', 'body', 'child']);
    expect(ledger.recovery!.retried).toEqual(['body']);
    expect(ledger.recovery!.details!.history!.body[0].verifierOutput).toBe('last check');
    expect(ledger.totalCost).toBe(12);
    expect(ledger.cycles.find(c => c.cycleId === 'sibling')!.cost).toBe(2);
  });
  it.each(['missing-verifier', 'throws', 'null', 'invalid', 'worker-throws', 'adapter-failed', 'adapter-incomplete'])('fails closed for %s', async kind => {
    const worker = vi.fn<RunWorker>((c, e, i) => {
      if (c.id !== 'body') return runWorker(c, e, i);
      if (kind === 'worker-throws') throw new Error('worker stopped');
      return { output: 'candidate', cost: 2, ...(kind.startsWith('adapter-') ? {
        workerResult: { execution: { status: kind === 'adapter-failed' ? 'failed' : 'incomplete' } } as any } : {}) };
    });
    const verify: VerifyMissionLoop = kind === 'throws' ? () => { throw new Error('verifier stopped'); }
      : kind === 'null' ? () => null as any : kind === 'invalid' ? () => ({ passed: 'yes', output: 'bad' } as any) : pass;
    const ledger = await new MissionConductor({ runWorker: worker,
      ...(kind === 'missing-verifier' ? {} : { verifyLoop: verify }) }).conduct(plan(), pool);
    expect(ledger.checkpoint).toMatchObject({ failed: ['body'], blocked: ['child'], completed: ['sibling'] });
    expect(ledger.cycles[0].loop!.status).toBe('failed');
    expect(worker.mock.calls.filter(([c]) => c.id === 'body')).toHaveLength(kind === 'missing-verifier' ? 0 : 1);
  });
  it('plans without executing or claiming loop completion and ignores caller/worker budget mutation', async () => {
    const p = plan(), bytes = JSON.stringify(p);
    const planned = await new MissionConductor().conduct(p, pool);
    expect(planned.cycles.every(c => c.loop === undefined)).toBe(true);
    expect(JSON.stringify(p)).toBe(bytes);
    const ledger = await new MissionConductor({ verifyLoop: fail, runWorker: (c, e, i) => {
      p.cycles[0].loop!.maxIterations = 100;
      if (c.loop) c.loop.maxIterations = 100;
      return runWorker(c, e, i);
    } }).conduct(p, pool);
    expect(ledger.cycles[0].loop!.iterations).toBe(3);
  });
  it('resumes passed nodes without rerunning and refuses untracked loop drift', async () => {
    const p = plan(), first = await new MissionConductor({ runWorker, verifyLoop: pass }).conduct(p, pool);
    const worker = vi.fn(runWorker), conductor = new MissionConductor({ runWorker: worker, verifyLoop: pass });
    expect((await conductor.conduct(p, pool, first)).cycles).toEqual(first.cycles);
    expect(worker).not.toHaveBeenCalled();
    p.cycles[0].loop!.criterion = 'different';
    await expect(conductor.conduct(p, pool, first)).rejects.toThrow('MISSION_LOOP_RESUME_DRIFT');
    delete p.cycles[0].loop;
    await expect(conductor.conduct(p, pool, first)).rejects.toThrow('MISSION_LOOP_RESUME_DRIFT');
  });
  it('executes a plan-only checkpoint without treating it as verified loop evidence', async () => {
    const p = plan(), planned = await new MissionConductor().conduct(p, pool);
    const ledger = await new MissionConductor({ runWorker, verifyLoop: pass }).conduct(p, pool, planned);
    expect(ledger.checkpoint.failed).toEqual([]);
    expect(ledger.cycles[0].loop!.status).toBe('passed');
  });
  it.each(['over-budget', 'zero-passed', 'short-exhausted', 'missing-diagnostic', 'failed-completed', 'schema'])('rejects %s saved loop outcomes', async kind => {
    const p = plan(), first = await new MissionConductor({ runWorker, verifyLoop: pass }).conduct(p, pool);
    const body = first.cycles[0].loop!;
    if (kind === 'over-budget') body.iterations = 4;
    if (kind === 'zero-passed') body.iterations = 0;
    if (kind === 'short-exhausted') body.status = 'exhausted';
    if (kind === 'missing-diagnostic') delete body.lastVerifierOutput;
    if (kind === 'failed-completed') body.status = 'failed';
    if (kind === 'schema') (body as any).version = 2;
    await expect(new MissionConductor().conduct(p, pool, first)).rejects.toThrow(/MISSION_LOOP_/);
  });
  it('ignores undeclared loop-looking worker fields on legacy tasks', async () => {
    const p = plan(); for (const c of p.cycles) delete c.loop;
    const verifier = vi.fn(pass);
    const ledger = await new MissionConductor({ verifyLoop: verifier, runWorker: () => ({ output: 'legacy', loop: { status: 'passed' } } as any) }).conduct(p, pool);
    expect(verifier).not.toHaveBeenCalled();
    expect(ledger.cycles.every(c => c.loop === undefined)).toBe(true);
  });
  it('keeps legacy error handling when a host throws a loop error on an undeclared body', async () => {
    const p = plan(); for (const c of p.cycles) delete c.loop;
    const ledger = await new MissionConductor({ runWorker: c => {
      if (c.id === 'body') throw new MissionLoopError('host error', { output: 'candidate', cost: 5 },
        { ...definition, iterations: 1, status: 'failed' });
      return {};
    } }).conduct(p, pool);
    expect(ledger.cycles[0].reason).toBe('worker error: host error');
    expect(ledger.cycles[0].loop).toBeUndefined();
    expect(ledger.cycles[0].cost).toBe(0);
  });
  it('invalidates changed loop specifications through the existing input identity cut', async () => {
    const p = plan(); p.recoveryPolicy = { version: 1, inputIdentity: true };
    const first = await new MissionConductor({ runWorker, verifyLoop: pass }).conduct(p, pool);
    p.cycles[0].loop!.criterion = 'updated criterion';
    const worker = vi.fn(runWorker);
    const next = await new MissionConductor({ runWorker: worker, verifyLoop: pass }).conduct(p, pool, first);
    expect(worker.mock.calls.map(([c]) => c.id)).toEqual(['body', 'child']);
    expect(next.cycles.find(c => c.cycleId === 'sibling')).toEqual(first.cycles.find(c => c.cycleId === 'sibling'));
  });
  it('routes a typed flow only after the body passes and counts a body as one transition', async () => {
    const p = JSON.parse(readFileSync('test/fixtures/mission-recovery/typed-flow.json', 'utf8'));
    const { flowPlaybookToMission } = await import('../../../src/flow/playbook-contracts.js');
    p.spec.steps[0].loop = { ...definition };
    p.spec.routing.maxTransitions = 2;
    const mission = flowPlaybookToMission(p, step => ({ id: step.id, runtime: 'codex', prompt: step.id }));
    const worker = vi.fn<RunWorker>(c => ({ output: c.id === 'judge' ? '{"approved":true}' : '"published"', cost: 2 }));
    const verified = await new MissionConductor({ runWorker: worker, verifyLoop: ({ iteration }) => ({ passed: iteration.iteration === 2, output: 'check' }) }).conduct(mission, pool);
    expect(worker.mock.calls.map(([c]) => c.id)).toEqual(['judge', 'judge', 'publish']);
    expect(verified.flowRouting!.completion.strictCompletion).toBe(true);
    const exhausted = await new MissionConductor({ runWorker: worker, verifyLoop: fail }).conduct(mission, pool);
    expect(exhausted.cycles).toHaveLength(1);
    expect(exhausted.flowRouting!.completion.terminalOutcome).toBe('failure');
    expect(exhausted.totalCost).toBe(6);
  });
  it('keeps passed body diagnostics and spend when typed output validation fails', async () => {
    const { flowPlaybookToMission } = await import('../../../src/flow/playbook-contracts.js');
    const p = JSON.parse(readFileSync('test/fixtures/mission-recovery/typed-flow.json', 'utf8'));
    p.spec.steps[0].loop = { ...definition };
    const mission = flowPlaybookToMission(p, step => ({ id: step.id, runtime: 'codex', prompt: step.id }));
    const ledger = await new MissionConductor({ runWorker, verifyLoop: pass }).conduct(mission, pool);
    expect(ledger.cycles).toHaveLength(1);
    expect(ledger.cycles[0]).toMatchObject({ cost: 2, loop: { status: 'passed' }, reason: expect.stringContaining('FLOW_INVALID_OUTPUT') });
    expect(ledger.totalCost).toBe(2);
  });
  it('runs an appended growth task loop using the same body and ledger', async () => {
    const p = plan(); p.growthPolicy = { version: 1, mode: 'evaluate-then-grow', taskCap: 4, maxRounds: 1 };
    let evaluated = 0;
    const ledger = await new MissionConductor({ runWorker, verifyLoop: pass, evaluateGrowth: ({ evidence }) => ({
      version: 1, reason: 'synthetic', evidence, cycles: ++evaluated === 1
        ? [{ id: 'appended', runtime: 'codex', prompt: 'fix locally', dependsOn: ['child'], loop: { ...definition } }] : [],
    }) }).conduct(p, pool);
    expect(ledger.cycles.at(-1)!.loop!.status).toBe('passed');
    expect(ledger.growth!.status).toBe('complete');
  });
  it('allows a verified body without returned output or spend', async () => {
    const ledger = await new MissionConductor({ runWorker: () => ({}), verifyLoop: pass }).conduct(plan(), pool);
    expect(ledger.cycles[0]).toMatchObject({ cost: 0, loop: { iterations: 1, status: 'passed' } });
    expect(ledger.totalCost).toBe(0);
  });
  it('fails recovered file effects without replaying or claiming a verified body', async () => {
    const h = harness(), bytes = 'already applied';
    try {
      await writeFile(join(h.dir, 'result.txt'), bytes);
      const p = plan(); p.cycles = [p.cycles[0]];
      p.cycles[0].fileEffect = { target: `file:result.txt@${payloadDigest(bytes)}`, payloadDigest: payloadDigest(bytes) };
      const worker = vi.fn(runWorker);
      const ledger = await new MissionConductor({ effectLedger: h.ledger(), runWorker: worker, verifyLoop: pass }).conduct(p, pool);
      expect(worker).not.toHaveBeenCalled();
      expect(ledger.checkpoint.failed).toEqual(['body']);
      expect(ledger.cycles[0].reason).toContain('MISSION_LOOP_EFFECT_RECOVERY');
    } finally { h.cleanup(); }
  });
  it('bounds verifier diagnostics and preserves them if the next worker fails', async () => {
    let calls = 0;
    await expect(runMissionLoop(plan().cycles[0], () => {
      if (++calls === 2) throw 'stopped'; return { output: 'candidate', cost: 2 };
    }, () => ({ passed: false, output: 'x'.repeat(5000) }))).rejects.toMatchObject({ message: 'stopped',
      result: { output: 'candidate', cost: 2 }, loop: { iterations: 2, lastVerifierOutput: 'x'.repeat(4096) } });
  });
});
