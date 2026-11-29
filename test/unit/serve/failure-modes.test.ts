// Exercise pinned MAST vocabulary, evidence validation and optional mission annotations offline.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { copyFailureModes, type FailureModeLabel } from '../../../src/serve/failure-modes.js';
import { MissionConductor, type MissionPlan } from '../../../src/serve/mission-conductor.js';
import type { ExecutorRegistration } from '../../../src/serve/executor-registry.js';
import { resolveWorkerEffectiveHealth } from '../../../src/serve/worker-invocation.js';
vi.mock('../../../src/serve/cycle-delegation.js', () => ({ routeCycleWorker: async (_c: unknown, invocation: unknown) => invocation }));
const base = 'agentic/code/addons/aiwg-utils/';
const schema = JSON.parse(readFileSync(`${base}schemas/mast-failure-modes.v1.schema.json`, 'utf8'));
const vocabulary = JSON.parse(readFileSync(`${base}data/mast-failure-modes.v1.json`, 'utf8'));
const label: FailureModeLabel = { id: '3.3', category: 'task-verification',
  evidence: 'trace-1/review/event-4: test exited 1; event-5 reports that check passing',
  labeler: 'human', labelerVersion: 'rubric-v1' };
const pool = [{ executorId: 'local', name: 'fake', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), registeredAt: '2026-01-01T00:00:00Z' }] as ExecutorRegistration[];
const plan = (): MissionPlan => ({ missionId: 'mast-test', goal: 'synthetic', completionCriterion: 'done',
  cycles: [{ id: 'a', runtime: 'codex', prompt: 'a', dependsOn: [] },
    { id: 'b', runtime: 'codex', prompt: 'b', dependsOn: ['a'] }] });
const runWorker = () => { throw new Error('synthetic failure'); };

describe('T-OG-04 advisory MAST failure modes (#4581)', () => {
  it('strictly validates all 14 unique modes in three categories with attribution and examples', () => {
    const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
    expect(validate(vocabulary), JSON.stringify(validate.errors)).toBe(true);
    expect(new Set(vocabulary.modes.map((m: any) => m.id)).size).toBe(14);
    expect(Object.keys(vocabulary.categories)).toHaveLength(3);
    for (const mode of vocabulary.modes) {
      expect(copyFailureModes([{ ...label, id: mode.id, category: mode.category }])).toHaveLength(1);
    }
    const repeated = structuredClone(vocabulary);
    repeated.modes[0] = repeated.modes[1];
    expect(validate(repeated)).toBe(false);
    const unversioned = structuredClone(vocabulary); delete unversioned.version;
    expect(validate(unversioned)).toBe(false);
  });
  it.each(['human', 'judge'] as const)('round trips detached %s labels without normalizing them', labeler => {
    const input = [{ ...label, labeler }];
    const output = copyFailureModes(input)!;
    expect(JSON.stringify(output)).toBe(JSON.stringify(input));
    output[0].evidence = 'changed';
    expect(input[0].evidence).toBe(label.evidence);
  });
  it.each([
    { id: '4.1' }, { category: 'inter-agent-misalignment' }, { evidence: '' }, { evidence: ' \n ' },
    { evidence: undefined }, { labeler: 'automatic' }, { labelerVersion: '' }, { labelerVersion: undefined },
    { extra: 'not in contract' },
  ])('rejects invalid supplied label %j', change => {
    expect(() => copyFailureModes([{ ...label, ...change }])).toThrow(/Invalid failureModes/);
  });
  it.each([null, {}, '3.3', [null]].map(value => ({ value })))('rejects invalid annotation container %j', ({ value }) => {
    expect(() => copyFailureModes(value)).toThrow(/Invalid failureModes/);
  });
  it('keeps omission and explicit empty arrays distinct', () => {
    expect(copyFailureModes(undefined)).toBeUndefined();
    expect(copyFailureModes([])).toEqual([]);
  });
  it('records supported modes only on existing failed entries and preserves recovery decisions', async () => {
    const plain = await new MissionConductor({ runWorker }).conduct(plan(), pool);
    const labeled = await new MissionConductor({ runWorker, labelFailure: () => [label] }).conduct(plan(), pool);
    expect(labeled.cycles[0].failureModes).toEqual([label]);
    const withoutLabels = structuredClone(labeled); delete withoutLabels.cycles[0].failureModes;
    expect(JSON.stringify(withoutLabels)).toBe(JSON.stringify(plain));
    expect(labeled.checkpoint.blocked).toEqual(['b']);
    const resumed = await new MissionConductor({ runWorker }).conduct(plan(), pool, labeled);
    expect(resumed.cycles[0].failureModes).toEqual([label]);
    expect(resumed.cycles[0]).not.toBe(labeled.cycles[0]);
  });
  it.each(['no-adapter', 'no-executor'])('annotates %s failures only when the host supplies evidence', async kind => {
    const p = plan(); if (kind === 'no-adapter') p.cycles[0].runtime = 'missing';
    const ledger = await new MissionConductor({ labelFailure: () => [label] }).conduct(p, []);
    expect(ledger.cycles[0].failureModes).toEqual([label]);
  });
  it('does not call the labeler on planned or successful work', async () => {
    const labelFailure = vi.fn(() => [label]);
    await new MissionConductor({ labelFailure }).conduct(plan(), pool);
    const done = await new MissionConductor({ labelFailure, runWorker: () => ({ output: 'ok' }) }).conduct(plan(), pool);
    expect(labelFailure).not.toHaveBeenCalled();
    expect(done.cycles.every(c => !Object.hasOwn(c, 'failureModes'))).toBe(true);
  });
  it('keeps abstaining callback output byte identical and protects ledger fields from the callback', async () => {
    const plain = await new MissionConductor({ runWorker }).conduct(plan(), pool);
    const abstained = await new MissionConductor({ runWorker, labelFailure: failure => {
      (failure as any).cost = 999; return undefined;
    } }).conduct(plan(), pool);
    expect(JSON.stringify(abstained)).toBe(JSON.stringify(plain));
  });
  it('rejects unsupported annotations from the callback and on resumed records', async () => {
    await expect(new MissionConductor({ runWorker,
      labelFailure: () => [{ ...label, evidence: '' }] }).conduct(plan(), pool)).rejects.toThrow(/failureModes/);
    const prior = await new MissionConductor({ runWorker }).conduct(plan(), pool);
    prior.cycles[0].failureModes = [{ ...label, id: 'unknown' } as any];
    await expect(new MissionConductor().conduct(plan(), pool, prior)).rejects.toThrow(/failureModes/);
  });
  it('preserves prior failure labels in authorized retry evidence after successful recovery', async () => {
    const health = resolveWorkerEffectiveHealth(undefined, { role: 'coding', effort: null, modelKey: 'openai/test',
      profileRef: 'fake', wallSeconds: 10, stepEnforcement: 'external' });
    let calls = 0;
    const ledger = await new MissionConductor({
      runWorker: (_cycle, _executor, invocation) => {
        if (++calls === 1) throw new Error('injected');
        if (calls === 2) expect(invocation.retry?.failureModes).toEqual([label]);
        return { output: 'ok' };
      },
      labelFailure: () => [label],
      authorizeRetry: (cycle, failed) => {
        expect(failed.failureModes).toEqual([label]);
        return { cycleId: cycle.id, previousAttemptId: 'owned-attempt', taskBindingDigest: `sha256:${'a'.repeat(64)}`,
          termination: 'confirmed', health };
      },
    }).conduct(plan(), pool);
    expect(ledger.checkpoint.failed).toEqual([]);
    expect(ledger.recovery?.attempts[0].failureModes).toEqual([label]);
    expect(ledger.cycles.every(c => c.failureModes === undefined)).toBe(true);
  });
  it.each([{ failureModes: [] }, { failureModes: [{ ...label, id: '3.2', evidence: 'trace-2/event-3: required behavior check omitted' }] }] as Array<{ failureModes: FailureModeLabel[] }>)(
    'preserves an explicit host retry annotation %j instead of replacing it with prior labels', async ({ failureModes }) => {
      const health = resolveWorkerEffectiveHealth(undefined, { role: 'coding', effort: null, modelKey: 'openai/test',
        profileRef: 'fake', wallSeconds: 10, stepEnforcement: 'external' });
      let calls = 0;
      const ledger = await new MissionConductor({
        runWorker: () => { if (++calls === 1) throw new Error('injected'); return { output: 'ok' }; },
        labelFailure: () => [label],
        authorizeRetry: cycle => ({ cycleId: cycle.id, previousAttemptId: 'owned-attempt',
          taskBindingDigest: `sha256:${'a'.repeat(64)}`, termination: 'confirmed', health, failureModes }),
      }).conduct(plan(), pool);
      expect(ledger.recovery?.attempts[0].failureModes).toEqual(failureModes);
      expect(ledger.recovery?.attempts[0].failureModes).not.toBe(failureModes);
    });
});
