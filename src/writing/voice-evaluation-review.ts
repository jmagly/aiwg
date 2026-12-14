import { writingFailure } from './writing-errors.js';
import { z } from 'zod';
import { evaluationHash, createBlindEvaluationPackets, parseEvaluationManifest, validateEvaluationStimuli, bootstrapAuthorMeans, type EvaluationStimulus, type EvaluationManifest } from './voice-evaluation.js';
import { evaluationBlindSchema, evaluationCalibrationSchema, type EvaluationBlindReview, type EvaluationCalibration } from './voice-evaluation-records.js';

const wordCount = (text: string) => (text.match(/\S+/gu) ?? []).length;
const ratio = (items: Array<{ text: string }>) => {
  const counts = items.map(i => wordCount(i.text));
  return Math.max(...counts) / Math.max(1, Math.min(...counts));
};
/** Use two-item blocks. Public packets and the private key must be stored/distributed separately. */
export function buildBlindVoicePairs(stimuli: EvaluationStimulus[], judges: Array<{ id: string; role: 'author' | 'reader' }>, options: { seed: string; maxLengthRatio: number; lengthPolicy: 'flag' | 'drop' }): EvaluationBlindReview {
  z.strictObject({ seed: z.string().min(1), maxLengthRatio: z.number().gte(1), lengthPolicy: z.enum(['flag', 'drop']) }).parse(options);
  if (stimuli.length !== 2) throw writingFailure('pair-review-requires-exactly-two-stimuli', 'calibration', 'Pair review requires exactly two stimuli');
  const prepared = createBlindEvaluationPackets(stimuli, judges, options.seed);
  const dropped = options.lengthPolicy === 'drop' && ratio(stimuli) > options.maxLengthRatio;
  const privateKeyMap = dropped ? [] : prepared.privateKeyMap;
  return evaluationBlindSchema.parse({ schemaVersion: 1, ...options, packets: dropped ? [] : prepared.packets.map(packet => ({ ...packet,
    length: { words: packet.items.map(i => wordCount(i.text)), ratio: ratio(packet.items), matched: ratio(packet.items) <= options.maxLengthRatio } })),
    privateKeyMap, privateKeySha256: evaluationHash(JSON.stringify(privateKeyMap)), excluded: dropped ? stimuli.map(s => s.id) : [], balance: prepared.balance });
}
/** Binds the displayed texts and versioned rubric. Hash any additional reference material into rubric.sha256. */
export function voiceReviewPacketHash(blind: EvaluationBlindReview, rubric: EvaluationCalibration['rubric']): string {
  return evaluationHash(JSON.stringify({ packets: blind.packets, rubric }));
}
function checkedLabels(rows: EvaluationCalibration['humanLabels'], ids: Set<string>) {
  const result = new Map<string, string | null>();
  for (const row of rows) {
    if (result.has(row.packetId)) throw writingFailure('duplicate-packet-labels', 'calibration', 'Duplicate packet labels');
    if (!ids.has(row.packetId)) throw writingFailure('unknown-label-packet', 'calibration', 'Unknown label packet');
    if (row.choice === null ? !row.missingReason : row.missingReason !== undefined) throw writingFailure('missing-label-requires-a-reason-observed-label-cannot-have-a-missing-reason', 'calibration', 'Missing label requires a reason; observed label cannot have a missing reason');
    result.set(row.packetId, row.choice);
  }
  return result;
}
interface Comparison {
  packetId: string; authorId: string; role: 'author' | 'reader'; length: 'matched' | 'unmatched'; comparisonId: string;
  firstId: string; human: string | null; judge: string | null; hPosition: string | null; jPosition: string | null;
  ownFamilyHuman: boolean | null; ownFamilyJudge: boolean | null;
}
function summarize(rows: Comparison[], options: EvaluationCalibration['bootstrap']) {
  const paired = rows.filter(r => r.human !== null && r.judge !== null);
  // Kappa uses position labels: all judges see the same position within a packet.
  const categories = ['option-1', 'option-2', 'tie'];
  const agreement = paired.length ? paired.filter(r => r.human === r.judge).length / paired.length : null;
  const chance = paired.length ? categories.reduce((sum, c) => sum + paired.filter(r => r.hPosition === c).length * paired.filter(r => r.jPosition === c).length / paired.length ** 2, 0) : 1;
  return { paired: paired.length, uniqueComparisons: new Set(paired.map(r => r.comparisonId)).size, missing: rows.length - paired.length,
    ties: paired.filter(r => r.human === 'tie' || r.judge === 'tie').length,
    agreement, kappa: agreement === null || chance >= 1 ? null : (agreement - chance) / (1 - chance),
    disagreementIds: paired.filter(r => r.human !== r.judge).map(r => r.packetId),
    uncertainty: bootstrapAuthorMeans(rows.map(r => ({ authorId: r.authorId, value: r.human === null || r.judge === null ? null : Number(r.human === r.judge) })), options) };
}
/** Every result stays advisory. Declared chronology, identities and reference hashes are not authenticated attendance. */
export function scoreVoiceCalibration(manifest: EvaluationManifest, input: unknown) {
  const m = parseEvaluationManifest(manifest); const record = evaluationCalibrationSchema.parse(input);
  if (record.manifestSha256 !== evaluationHash(JSON.stringify(m))) throw writingFailure('calibration-manifest-hash-mismatch', 'calibration', 'Calibration manifest hash mismatch');
  if (Date.parse(record.createdAt) < Date.parse(record.collectionStartedAt)) throw writingFailure('calibration-record-predates-collection', 'calibration', 'Calibration record predates collection');
  const t = record.threshold;
  if (t && (Date.parse(t.registeredAt) >= Date.parse(record.collectionStartedAt) || Date.parse(t.registeredAt) <= Date.parse(t.pilotCompletedAt))) throw writingFailure('register-thresholds-after-pilot-and-before-collection', 'calibration', 'Register thresholds after pilot and before collection');
  const { blind } = record;
  if (blind.privateKeySha256 !== evaluationHash(JSON.stringify(blind.privateKeyMap))) throw writingFailure('sealed-key-hash-mismatch', 'calibration', 'Sealed key hash mismatch');
  const packetHash = voiceReviewPacketHash(blind, record.rubric);
  if ([record.evidencePacketSha256, record.humanPacketSha256, record.judgePacketSha256].some(h => h !== packetHash)) throw writingFailure('human-and-judge-must-use-the-same-evidence-packet-and-rubric', 'calibration', 'Human and judge must use the same evidence packet and rubric');
  if (record.humanReferenceSha256 !== evaluationHash(JSON.stringify(record.humanLabels))) throw writingFailure('human-reference-labels-hash-mismatch', 'calibration', 'Human reference labels hash mismatch');
  const judge = m.judges.find(j => j.id === record.judgeId);
  if (!judge) throw writingFailure('unknown-model-judge', 'calibration', 'Unknown model judge');
  const family = m.models.find(v => v.id === judge.modelId)!.family;
  const ids = new Set(blind.packets.map(p => p.packetId));
  if (ids.size !== blind.packets.length || new Set(blind.privateKeyMap.map(p => p.packetId)).size !== blind.privateKeyMap.length || blind.privateKeyMap.length !== ids.size) throw writingFailure('duplicate-or-missing-packet-keys', 'calibration', 'Duplicate or missing packet keys');
  const human = checkedLabels(record.humanLabels, ids), model = checkedLabels(record.judgeLabels, ids);
  const stimuli = new Map<string, EvaluationStimulus>();
  const rows: Comparison[] = blind.privateKeyMap.map(key => {
    const packet = blind.packets.find(p => p.packetId === key.packetId);
    if (!packet || packet.role !== key.role || JSON.stringify(packet.items) !== JSON.stringify(key.items.map(i => ({ label: i.label, text: i.stimulus.text })))) throw writingFailure('public-packet-key-mismatch', 'calibration', 'Public packet/key mismatch');
    if (JSON.stringify(key.items.map(i => i.label)) !== JSON.stringify(['option-1', 'option-2']) || key.items[0].stimulus.id === key.items[1].stimulus.id) throw writingFailure('invalid-pair-labels-or-identical-stimuli', 'calibration', 'Invalid pair labels or identical stimuli');
    const humanJudge = m.humanJudges.find(j => j.id === key.judgeId && j.role === key.role);
    const [a, b] = key.items.map(i => i.stimulus);
    if (!humanJudge || a.authorId !== b.authorId || a.taskId !== b.taskId || a.heldoutDocumentId !== b.heldoutDocumentId || key.role === 'author' && humanJudge.authorId !== a.authorId) throw writingFailure('invalid-human-judge-or-author-task-block', 'calibration', 'Invalid human judge or author/task block');
    for (const { stimulus } of key.items) {
      if (stimuli.has(stimulus.id) && JSON.stringify(stimuli.get(stimulus.id)) !== JSON.stringify(stimulus)) throw writingFailure('conflicting-stimulus-identities', 'calibration', 'Conflicting stimulus identities');
      stimuli.set(stimulus.id, stimulus);
    }
    const expectedLength = { words: key.items.map(i => wordCount(i.stimulus.text)), ratio: ratio(key.items.map(i => i.stimulus)), matched: ratio(key.items.map(i => i.stimulus)) <= blind.maxLengthRatio };
    if (JSON.stringify(packet.length) !== JSON.stringify(expectedLength)) throw writingFailure('packet-length-metadata-mismatch', 'calibration', 'Packet length metadata mismatch');
    const length = ratio(key.items.map(i => i.stimulus)) <= blind.maxLengthRatio ? 'matched' as const : 'unmatched' as const;
    if (length === 'unmatched' && blind.lengthPolicy === 'drop') throw writingFailure('dropped-length-mismatch-retained-in-packet', 'calibration', 'Dropped length mismatch retained in packet');
    const hPosition = human.get(key.packetId) ?? null, jPosition = model.get(key.packetId) ?? null;
    const resolve = (label: string | null) => label === null || label === 'tie' ? label : `stimulus:${key.items.find(i => i.label === label)!.stimulus.id}`;
    const own = key.items.filter(i => i.stimulus.modelId !== null && m.models.find(v => v.id === i.stimulus.modelId)?.family === family);
    const h = resolve(hPosition), j = resolve(jPosition);
    const eligible = own.length === 1 && h !== null && j !== null;
    return { packetId: key.packetId, authorId: a.authorId, role: key.role, length,
      comparisonId: JSON.stringify([key.role, ...[a.id, b.id].sort()]), firstId: key.items[0].stimulus.id,
      human: h, judge: j, hPosition, jPosition,
      ownFamilyHuman: eligible ? h === `stimulus:${own[0].stimulus.id}` : null, ownFamilyJudge: eligible ? j === `stimulus:${own[0].stimulus.id}` : null };
  });
  validateEvaluationStimuli(m, [...stimuli.values()]);
  const groups = (['author', 'reader'] as const).flatMap(role => (['all', 'matched', 'unmatched'] as const).map(length => ({ role, length,
    ...summarize(rows.filter(r => r.role === role && (length === 'all' || r.length === length)), { ...record.bootstrap, seed: `${record.bootstrap.seed}:${role}:${length}` }) })));
  const paired = rows.filter(r => r.human !== null && r.judge !== null);
  const preference = paired.filter(r => r.ownFamilyJudge !== null);
  const rate = (values: boolean[]) => values.length ? values.filter(Boolean).length / values.length : null;
  const judgeOwnFamilyRate = rate(preference.map(r => r.ownFamilyJudge!)), humanOwnFamilyRate = rate(preference.map(r => r.ownFamilyHuman!));
  const orderSwaps = { comparisons: 0, humanInconsistent: 0, judgeInconsistent: 0 };
  for (let i = 0; i < paired.length; i++) for (let j = i + 1; j < paired.length; j++) {
    const a = paired[i], b = paired[j];
    if (a.comparisonId === b.comparisonId && a.firstId !== b.firstId) {
      orderSwaps.comparisons++; orderSwaps.humanInconsistent += Number(a.human !== b.human); orderSwaps.judgeInconsistent += Number(a.judge !== b.judge);
    }
  }
  // Threshold qualification uses intended-reader, length-matched pairs only. Replicated label orders count once.
  const reference = groups.find(g => g.role === 'reader' && g.length === 'matched')!;
  const status = !t ? 'advisory' as const : reference.uniqueComparisons < t.minPairs ? 'insufficient' as const
    : reference.agreement !== null && reference.kappa !== null && reference.agreement >= t.minAgreement && reference.kappa >= t.minKappa ? 'threshold-met' as const : 'threshold-not-met' as const;
  return { schemaVersion: 1 as const, status, judge: m.models.find(v => v.id === judge.modelId)!, rubric: record.rubric,
    evidencePacketSha256: packetHash, humanReferenceSha256: record.humanReferenceSha256, groups,
    positionBias: { humanPicksFirstRate: rate(paired.map(r => r.hPosition === 'option-1')), judgePicksFirstRate: rate(paired.map(r => r.jPosition === 'option-1')) }, orderSwaps,
    selfPreference: { eligible: preference.length, judgeOwnFamilyRate, humanOwnFamilyRate, excess: judgeOwnFamilyRate === null || humanOwnFamilyRate === null ? null : judgeOwnFamilyRate - humanOwnFamilyRate },
    humanQualityValidated: false as const, publicationGate: false as const, authorshipCertification: false as const };
}
