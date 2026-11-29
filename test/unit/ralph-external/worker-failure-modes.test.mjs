// Replay optional retry annotations and pre-MAST worker record bytes with synthetic evidence.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { workerRetryRecordFields, prepareWorkerRetry } from '../../../tools/ralph-external/lib/worker-retry-evidence.mjs';
const label = { id: '1.2', category: 'specification-system-design', evidence: 'trace-1/event-3: review-only role edited a file',
  labeler: 'judge', labelerVersion: 'judge-config-v1/prompt-digest' };
const golden = JSON.parse(readFileSync('test/fixtures/mission-recovery/legacy-worker-retry.json', 'utf8'));

describe('T-OG-04 worker retry MAST labels (#4581)', () => {
  it.each(golden)('keeps $name retry record bytes identical to origin/main', ({ evidence, bytes }) => {
    expect(JSON.stringify(workerRetryRecordFields(evidence))).toBe(bytes);
  });
  it('retains detached evidence-backed labels in the existing record projection', () => {
    const observation = label.evidence;
    const evidence = { taskBindingDigest: `sha256:${'a'.repeat(64)}`, failureModes: [label], missionRetry: { failureModes: [label] } };
    const record = workerRetryRecordFields(evidence);
    expect(record.failureModes).toEqual([label]);
    expect(record.missionRetry.failureModes).toEqual([label]);
    record.failureModes[0].evidence = 'changed';
    record.missionRetry.failureModes[0].evidence = 'changed nested';
    expect(evidence.failureModes[0].evidence).toBe(observation);
    expect(evidence.missionRetry.failureModes[0].evidence).toBe(observation);
  });
  it.each([{ id: '9.9' }, { evidence: undefined }, { evidence: '  ' }, { category: 'task-verification' }])(
    'rejects invalid annotations even on direct record projection %j', change => {
      expect(() => workerRetryRecordFields({ failureModes: [{ ...label, ...change }] })).toThrow(/failureModes/);
      expect(() => workerRetryRecordFields({ missionRetry: { failureModes: [{ ...label, ...change }] } })).toThrow(/failureModes/);
    });
  it('requires authenticated predecessor evidence before attaching labels', async () => {
    const options = { runDir: '/synthetic/run', failureModes: [label] };
    const context = { saved: { request: { role: 'coding', task: 'implementation', group: 'workers' },
      invocation: { briefDigest: null } }, inspect: async () => false };
    await expect(prepareWorkerRetry(options, context)).rejects.toThrow(/bound worker retry evidence/);
    expect(await prepareWorkerRetry({ runDir: options.runDir }, context)).toBeNull();
  });
  it.each(['AIWG_IMPLEMENTATION_MISSING', 'BROKEN_VALIDATOR'])('handles optional support availability %s', async code => {
    vi.resetModules();
    vi.doMock('../../../tools/_resolve-impl.mjs', async () => {
      const actual = await vi.importActual('../../../tools/_resolve-impl.mjs');
      return { ...actual, importImpl: (url, module) => module === 'serve/failure-modes.js'
        ? Promise.reject(Object.assign(new Error('synthetic unavailable validator'), { code }))
        : actual.importImpl(url, module) };
    });
    try {
      const load = import('../../../tools/ralph-external/lib/worker-retry-evidence.mjs');
      if (code === 'BROKEN_VALIDATOR') await expect(load).rejects.toMatchObject({ code });
      else {
        const owner = await load;
        expect(owner.workerRetryRecordFields(null)).toEqual({});
        expect(() => owner.workerRetryRecordFields({ failureModes: [label] })).toThrow(/validation is unavailable/);
      }
    } finally {
      vi.doUnmock('../../../tools/_resolve-impl.mjs'); vi.resetModules();
    }
  });
});
