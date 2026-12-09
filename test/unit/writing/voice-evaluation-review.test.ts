import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluationHash } from '../../../src/writing/voice-evaluation.js';
import { buildBlindVoicePairs, scoreVoiceCalibration, voiceReviewPacketHash } from '../../../src/writing/voice-evaluation-review.js';
const fixture = () => JSON.parse(readFileSync('test/fixtures/writing/evaluation-study.v1.json', 'utf8'));
function setup() {
  const { manifest, stimuli, bootstrap } = fixture();
  const block = [stimuli[0], stimuli[8]];
  const blind = buildBlindVoicePairs(block, manifest.humanJudges.filter((j: any) => j.role === 'reader'), { seed: 'fixture', maxLengthRatio: 3, lengthPolicy: 'flag' });
  const rubric = { version: 'synthetic-v1', sha256: evaluationHash('synthetic rubric'), dimension: 'reader-suitability' };
  const humanLabels = blind.privateKeyMap.map((p: any) => ({ packetId: p.packetId, choice: p.items.find((i: any) => i.stimulus.id === block[0].id).label }));
  const packetSha256 = voiceReviewPacketHash(blind, rubric);
  const record = { schemaVersion: 1, createdAt: '2026-09-05T12:00:00Z', collectionStartedAt: '2026-09-04T12:00:00Z', manifestSha256: evaluationHash(JSON.stringify(manifest)), evidencePacketSha256: packetSha256, humanPacketSha256: packetSha256, judgePacketSha256: packetSha256, humanReferenceSha256: evaluationHash(JSON.stringify(humanLabels)), independentOfFinalData: true, rubric, judgeId: 'judge', blind, humanLabels, judgeLabels: structuredClone(humanLabels), threshold: null, bootstrap };
  return { manifest, block, record };
}
describe('blind voice review and calibration', () => {
  it('separates opaque public packets from sealed identities and balances positions', () => {
    const { record, block } = setup();
    expect(JSON.stringify(record.blind.packets)).not.toContain('stimulus');
    expect(JSON.stringify(record.blind.packets)).not.toContain('judgeId');
    expect(record.blind.privateKeySha256).toBe(evaluationHash(JSON.stringify(record.blind.privateKeyMap)));
    expect(record.blind.privateKeyMap.filter((p: any) => p.items[0].stimulus.id === block[0].id)).toHaveLength(2);
    const dropped = buildBlindVoicePairs(block, [{ id: 'r', role: 'reader' }], { seed: 's', maxLengthRatio: 1, lengthPolicy: 'drop' });
    expect(dropped.packets).toEqual([]); expect(dropped.excluded).toHaveLength(2);
    expect(() => buildBlindVoicePairs(block, [], { seed: 's', maxLengthRatio: .5, lengthPolicy: 'flag' })).toThrow();
  });
  it('scores kappa and identity agreement across swapped labels without treating texts as independent', () => {
    const { manifest, record } = setup();
    const result = scoreVoiceCalibration(manifest, record);
    expect(result.status).toBe('advisory'); expect(result.publicationGate).toBe(false);
    expect(result.groups.find((g: any) => g.role === 'reader' && g.length === 'all')).toMatchObject({ paired: 4, uniqueComparisons: 1, agreement: 1, kappa: 1, disagreementIds: [], uncertainty: { authors: 1, interval: null } });
    expect(result.positionBias.judgePicksFirstRate).toBe(.5);
    expect(result.orderSwaps.judgeInconsistent).toBe(0);
  });
  it('reproduces a nontrivial agreement table and kappa without inventing independent authors', () => {
    const { manifest, block, record } = setup();
    const labels = [...Array.from({length:8},()=>['option-1','option-1']), ...Array.from({length:6},()=>['option-2','option-2']), ...Array.from({length:3},()=>['option-1','option-2']), ...Array.from({length:3},()=>['option-2','option-1'])];
    record.blind.packets = []; record.blind.privateKeyMap = []; record.humanLabels = []; record.judgeLabels = [];
    labels.forEach(([human, judge], index) => {
      const pair = buildBlindVoicePairs(block.map((s: any) => ({ ...s, id: `${s.id}-${index}` })), [{ id: 'reader-0', role: 'reader' }], { seed: `test-${index}`, maxLengthRatio: 3, lengthPolicy: 'flag' });
      record.blind.packets.push(...pair.packets); record.blind.privateKeyMap.push(...pair.privateKeyMap);
      record.humanLabels.push({packetId:pair.packets[0].packetId,choice:human}); record.judgeLabels.push({packetId:pair.packets[0].packetId,choice:judge});
    });
    record.blind.privateKeySha256 = evaluationHash(JSON.stringify(record.blind.privateKeyMap)); record.humanReferenceSha256 = evaluationHash(JSON.stringify(record.humanLabels));
    record.evidencePacketSha256 = record.humanPacketSha256 = record.judgePacketSha256 = voiceReviewPacketHash(record.blind,record.rubric);
    const result=scoreVoiceCalibration(manifest,record).groups.find((g:any)=>g.role==='reader'&&g.length==='all')!;
    expect(result.agreement).toBe(.7); expect(result.kappa).toBeCloseTo(.393939,5); expect(result.uncertainty).toMatchObject({authors:1,interval:null});
  });
  it('reports missing rows, explicit nulls, ties, disagreement and degenerate kappa separately', () => {
    const { manifest, record } = setup();
    record.judgeLabels[0].choice = 'tie'; record.judgeLabels[1].choice = null; record.judgeLabels[1].missingReason = 'declined'; record.judgeLabels.pop();
    const result = scoreVoiceCalibration(manifest, record);
    expect(result.groups.find((g: any) => g.role === 'reader' && g.length === 'all')).toMatchObject({ paired: 2, missing: 2, ties: 1, agreement: .5 });
    expect(result.groups.find((g: any) => g.role === 'reader' && g.length === 'all').disagreementIds).toHaveLength(1);
    record.judgeLabels = record.humanLabels.map((l: any) => ({ ...l, choice: 'tie' })); record.humanLabels = structuredClone(record.judgeLabels); record.humanReferenceSha256 = evaluationHash(JSON.stringify(record.humanLabels));
    expect(scoreVoiceCalibration(manifest, record).groups.find((g: any) => g.length === 'all').kappa).toBeNull();
  });
  it('audits own-family preference and swapped-position inconsistency against the human baseline', () => {
    const { manifest, record } = setup();
    manifest.models.find((m: any) => m.id === 'judge').family = 'family-b'; record.manifestSha256 = evaluationHash(JSON.stringify(manifest));
    record.judgeLabels = record.blind.privateKeyMap.map((p: any) => ({ packetId: p.packetId, choice: p.items.find((i: any) => i.stimulus.modelId === 'family-b').label }));
    expect(scoreVoiceCalibration(manifest, record).selfPreference).toMatchObject({ eligible: 4, judgeOwnFamilyRate: 1, humanOwnFamilyRate: 0, excess: 1 });
    record.judgeLabels.forEach((l: any) => { l.choice = 'option-1'; });
    expect(scoreVoiceCalibration(manifest, record).orderSwaps.judgeInconsistent).toBeGreaterThan(0);
  });
  it('binds exact evidence, rubric, human labels, sealed key and circular-judge identities', () => {
    for (const field of ['humanPacketSha256', 'judgePacketSha256', 'humanReferenceSha256', 'manifestSha256']) {
      const { manifest, record } = setup(); record[field] = '0'.repeat(64); expect(() => scoreVoiceCalibration(manifest, record)).toThrow();
    }
    const { manifest, record } = setup(); record.blind.privateKeyMap[0].items.reverse(); expect(() => scoreVoiceCalibration(manifest, record)).toThrow('key');
    const circular = setup(); circular.manifest.models.find((m: any) => m.id === 'judge').family = 'extract'; expect(() => scoreVoiceCalibration(circular.manifest, circular.record)).toThrow('independent');
    const unknown = setup(); unknown.record.judgeLabels[0].packetId = 'unknown'; expect(() => scoreVoiceCalibration(unknown.manifest, unknown.record)).toThrow('packet');
    const dup = setup(); dup.record.judgeLabels.push(dup.record.judgeLabels[0]); expect(() => scoreVoiceCalibration(dup.manifest, dup.record)).toThrow('Duplicate');
  });
  it('requires pilot-bound thresholds before collection; repeated packets cannot inflate minimum pairs', () => {
    const { manifest, record } = setup();
    record.threshold = { registeredAt: '2026-09-03T12:00:00Z', pilotSha256: evaluationHash('pilot'), pilotCompletedAt: '2026-09-02T12:00:00Z', minPairs: 2, minAgreement: .8, minKappa: .5 };
    expect(scoreVoiceCalibration(manifest, record).status).toBe('insufficient');
    record.threshold.minPairs = 1;
    expect(scoreVoiceCalibration(manifest, record).status).toBe('threshold-met');
    record.threshold.registeredAt = record.collectionStartedAt;
    expect(() => scoreVoiceCalibration(manifest, record)).toThrow('before');
    record.threshold = null; record.independentOfFinalData = false;
    expect(() => scoreVoiceCalibration(manifest, record)).toThrow();
  });
});
