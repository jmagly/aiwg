// Golden bytes for opt-out dependency missions and opt-in correction ledgers.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { MissionConductor, type MissionPlan } from '../../../src/serve/mission-conductor.js';
import type { ExecutorRegistration } from '../../../src/serve/executor-registry.js';
import { resolveWorkerEffectiveHealth } from '../../../src/serve/worker-invocation.js';
vi.mock('../../../src/serve/cycle-delegation.js', () => ({ routeCycleWorker: async (_c: unknown, i: unknown) => i }));
const plans = JSON.parse(readFileSync('test/fixtures/mission-recovery/missions.json', 'utf8'));
const pool = [{ executorId: 'local', name: 'fake', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), registeredAt: '2026-01-01T00:00:00Z' }] as ExecutorRegistration[];
const health = resolveWorkerEffectiveHealth(undefined, { role: 'coding', effort: null, modelKey: 'openai/test',
  profileRef: 'fake', wallSeconds: 10, stepEnforcement: 'external' });
const authorizeRetry = (c: { id: string }) => ({ cycleId: c.id, previousAttemptId: 'owned',
  taskBindingDigest: `sha256:${'a'.repeat(64)}`, termination: 'confirmed' as const, health });
export async function dependencyLedgers() {
  const p: MissionPlan = structuredClone(plans.diamond);
  const planned = await new MissionConductor().conduct(p, pool);
  const first = await new MissionConductor({ runWorker: c => {
    if (c.id === 'left') throw new Error('injected'); return { output: c.id, cost: 2 };
  } }).conduct(p, pool);
  const resumed = await new MissionConductor({ runWorker: c => ({ output: c.id, cost: 2 }), authorizeRetry }).conduct(p, pool, first);
  return { planned, first, resumed };
}
export async function correctionLedgers() {
  const p: MissionPlan = structuredClone(plans.diamond);
  p.recoveryPolicy = { version: 1, attemptHistory: true, inputIdentity: true };
  let failed = false;
  const conductor = new MissionConductor({ authorizeRetry, runWorker: c => {
    if (c.id === 'left' && !failed) { failed = true; throw new Error('injected'); }
    return { output: c.prompt, cost: 2 };
  } });
  const first = await conductor.conduct(p, pool);
  p.cycles.find(c => c.id === 'left')!.prompt = 'corrected intermediate';
  const stale = await new MissionConductor().conduct(p, pool, first);
  const resumed = await conductor.conduct(p, pool, stale);
  return { first, stale, resumed };
}
describe('T-OG-04 mission recovery golden ledger bytes', () => {
  it('matches dependency ledgers captured from origin/main before #4588', async () => {
    expect(JSON.stringify(await dependencyLedgers(), null, 2) + '\n')
      .toBe(readFileSync('test/fixtures/mission-recovery/dependency-ledgers.json', 'utf8'));
  });
  it('matches versioned history and correction ledgers', async () => {
    expect(JSON.stringify(await correctionLedgers(), null, 2) + '\n')
      .toBe(readFileSync('test/fixtures/mission-recovery/correction-ledgers.json', 'utf8'));
  });
});
