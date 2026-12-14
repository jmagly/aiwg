import { writingFailure } from './writing-errors.js';
import { z } from 'zod';
import { bootstrapAuthorMeans, parseEvaluationManifest, validateEvaluationStimuli, type EvaluationManifest, type EvaluationStimulus } from './voice-evaluation.js';
import { evaluationBootstrapSchema } from './voice-evaluation-records.js';

const words = (text: string) => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
/** Transparent surface features, not a validated author embedding; no demographic or origin inference. */
function style(text: string): number[] | null {
  const tokens = words(text); if (!tokens.length) return null;
  const sentences = Math.max(1, (text.match(/[.!?。！？]+/gu) ?? []).length);
  return [
    Math.min(1, tokens.reduce((n, w) => n + [...w].length, 0) / tokens.length / 20),
    Math.min(1, tokens.length / sentences / 60),
    ...[/[,，]/gu, /[;；]/gu, /[?？]/gu, /[!！]/gu, /\n\s*\n/gu].map(re => Math.min(1, (text.match(re) ?? []).length / tokens.length)),
  ];
}
export function voiceStyleDistance(left: string, right: string): number | null {
  const a = style(left), b = style(right);
  return a && b ? a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length : null;
}
export const evaluationControlScoreSchema = z.strictObject({
  kind: z.enum(['same-author-different-topic', 'different-author-same-topic']),
  leftDocumentId: z.string().min(1), rightDocumentId: z.string().min(1), similarity: z.number().min(0).max(1).nullable(),
});
export type EvaluationControlScore = z.infer<typeof evaluationControlScoreSchema>;
const controlKey = (row: Omit<EvaluationControlScore, 'similarity'>) => JSON.stringify([row.kind, ...[row.leftDocumentId, row.rightDocumentId].sort()]);
/** A negative author-minus-topic margin flags topic-following in the supplied controls, not causation. */
export function auditEvaluationControls(input: EvaluationManifest, observations: EvaluationControlScore[]) {
  const m = parseEvaluationManifest(input); const rows = z.array(evaluationControlScoreSchema).parse(observations);
  const expected = new Set(m.controls.map(controlKey)); const seen = new Set<string>();
  for (const row of rows) {
    const key = controlKey(row);
    if (seen.has(key)) throw writingFailure('duplicate-control-observations', 'evaluation.controls', 'Duplicate control observations');
    if (!expected.has(key)) throw writingFailure('observation-is-not-a-declared-control', 'evaluation.controls', 'Observation is not a declared control');
    seen.add(key);
  }
  const mean = (kind: string) => {
    const group = rows.filter(r => r.kind === kind && r.similarity !== null);
    return group.length ? group.reduce((s, r) => s + r.similarity!, 0) / group.length : null;
  };
  const author = mean('same-author-different-topic'), topic = mean('different-author-same-topic');
  const margin = author === null || topic === null ? null : author - topic;
  return { sameAuthorDifferentTopic: author, differentAuthorSameTopic: topic, authorMinusTopic: margin, topicLeakageSignal: margin === null ? null : margin < 0, missing: expected.size - rows.filter(r => r.similarity !== null).length, publicationGate: false as const };
}
/** Lexical overlap is a deliberate topic-sensitive negative control, never an author authenticity metric. */
export function measureEvaluationControls(input: EvaluationManifest) {
  const m = parseEvaluationManifest(input); const documents = new Map(m.documents.map(d => [d.id, d]));
  return (['surface-style-v1', 'word-jaccard-negative-control-v1'] as const).map(metricVersion => {
    const observations = m.controls.map(c => {
      const a = documents.get(c.leftDocumentId)!.text, b = documents.get(c.rightDocumentId)!.text;
      const left = new Set(words(a)), right = new Set(words(b));
      const intersection = [...left].filter(v => right.has(v)).length;
      const denominator = new Set([...left, ...right]).size;
      const distance = voiceStyleDistance(a, b);
      return { ...c, similarity: metricVersion === 'surface-style-v1' ? distance === null ? null : 1 - distance : denominator ? intersection / denominator : null };
    });
    return { metricVersion, observations, ...auditEvaluationControls(m, observations) };
  });
}

type Bootstrap = z.infer<typeof evaluationBootstrapSchema>;
/** Comparable outputs share topic and experimental cell. Task IDs can differ across authors. */
export function measureVoiceDiversity(input: EvaluationManifest, stimuliInput: EvaluationStimulus[], options: Bootstrap) {
  const m = parseEvaluationManifest(input); const stimuli = validateEvaluationStimuli(m, stimuliInput);
  const bootstrap = evaluationBootstrapSchema.parse(options);
  const dimensions = ['within-author-preservation', 'between-author-diversity'] as const;
  const metadata = (s: EvaluationStimulus) => {
    const voluntary = m.voluntaryStrata.find(v => v.authorId === s.authorId);
    return { condition: s.conditionId, workflow: s.workflow, genre: s.genre, length: s.lengthBand, editingStrength: s.editingStrength,
      language: voluntary?.language ?? 'not-supplied', proficiency: voluntary?.proficiency ?? 'not-supplied',
      modelFamily: s.modelId === null ? 'unassisted' : m.models.find(v => v.id === s.modelId)!.family };
  };
  const group = new Map<string, Array<{ authorId: string; value: number | null }>>();
  let comparisons = 0;
  for (const s of stimuli) {
    const source = m.documents.find(d => d.id === s.heldoutDocumentId)!;
    const meta = metadata(s), cell = JSON.stringify(meta);
    const others = stimuli.filter(t => t.authorId !== s.authorId && JSON.stringify(metadata(t)) === cell && m.documents.find(d => d.id === t.heldoutDocumentId)!.topic === source.topic);
    const distances = others.map(t => voiceStyleDistance(s.text, t.text)).filter((v): v is number => v !== null);
    comparisons += distances.length;
    const preservation = voiceStyleDistance(source.text, s.text);
    const values = [preservation === null ? null : 1 - preservation, distances.length ? distances.reduce((a, b) => a + b, 0) / distances.length : null];
    dimensions.forEach((dimension, index) => {
      for (const [axis, value] of Object.entries(meta)) {
        const key = JSON.stringify([axis, value, dimension]); const rows = group.get(key) ?? [];
        rows.push({ authorId: s.authorId, value: values[index] }); group.set(key, rows);
      }
    });
  }
  const strata = [...group.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, rows]) => {
    const [axis, value, dimension] = JSON.parse(key) as string[];
    return { axis, value, dimension, missing: rows.filter(r => r.value === null).length, observations: rows.length,
      ...bootstrapAuthorMeans(rows, { ...bootstrap, seed: `${bootstrap.seed}:${key}` }) };
  });
  return { metricVersion: 'surface-style-v1' as const, comparisons: comparisons / 2, strata,
    calibration: 'not-established' as const, authorshipCertification: false as const, publicationGate: false as const };
}
