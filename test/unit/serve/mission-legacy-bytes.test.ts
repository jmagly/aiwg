// Byte regression fixture captured from origin/main before dependency recovery.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { MissionConductor, type MissionPlan } from '../../../src/serve/mission-conductor.js';
import type { ExecutorRegistration } from '../../../src/serve/executor-registry.js';
vi.mock('../../../src/serve/cycle-delegation.js', () => ({ routeCycleWorker: async (_c: unknown, invocation: unknown) => invocation }));
const pool = [{ executorId: 'local', name: 'fake', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), registeredAt: '2026-01-01T00:00:00Z' }] as ExecutorRegistration[];
const plan: MissionPlan = { missionId: 'legacy', goal: 'synthetic', completionCriterion: 'done', cycles: [
  { id: 'a', runtime: 'codex', prompt: 'a' }, { id: 'b', runtime: 'codex', prompt: 'b' },
] };
describe('legacy mission ledger bytes', () => {
  it('matches the pre-dependency fixture for planning, failure and resume', async () => {
    const planned = await new MissionConductor().conduct(plan, pool);
    const first = await new MissionConductor({ runWorker: c => { if (c.id === 'a') throw new Error('injected');
      return { output: c.id, cost: 2 }; } }).conduct(plan, pool);
    const resumed = await new MissionConductor({ runWorker: c => ({ output: c.id, cost: 2 }) }).conduct(plan, pool, first);
    const bytes = JSON.stringify({ planned, first, resumed }, null, 2) + '\n';
    expect(bytes).toBe(readFileSync('test/fixtures/mission-recovery/legacy-ledgers.json', 'utf8'));
  });
});
