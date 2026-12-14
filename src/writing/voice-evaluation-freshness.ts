import { writingFailure } from './writing-errors.js';
import { z } from 'zod';
import { evaluationHash, type EvaluationManifest, type EvaluationStimulus } from './voice-evaluation.js';

const id = z.string().min(1).max(120);
const pin = z.strictObject({ id, sha256: z.string().regex(/^[a-f0-9]{64}$/) });
export const evaluationSnapshotSchema = z.strictObject({
  sliceId: id, authorId: id, channel: z.enum(['article', 'social', 'email', 'engineering', 'conversation']),
  consumer: id, language: z.string().min(1), stimulusIds: z.array(id).min(1), model: pin, profile: pin, template: pin,
});
export const evaluationCurrentSchema = z.strictObject({
  schemaVersion: z.literal(1), models: z.array(pin), profiles: z.array(pin), templates: z.array(pin),
});
export type EvaluationSnapshot = z.infer<typeof evaluationSnapshotSchema>;
export type EvaluationCurrent = z.infer<typeof evaluationCurrentSchema>;
const sliceResult = evaluationSnapshotSchema.omit({ stimulusIds: true, model: true, profile: true, template: true }).extend({
  modelId: id, profileId: id, templateId: id, stale: z.boolean(), reasons: z.array(z.string().min(1)),
});
export const evaluationFreshnessSchema = z.strictObject({
  status: z.literal('advisory'), gaps: z.array(z.string().min(1)), slices: z.array(sliceResult), publicationGate: z.literal(false),
});
interface SnapshotStudy { manifest: EvaluationManifest; stimuli: EvaluationStimulus[]; snapshots?: EvaluationSnapshot[] }
function unique(values: string[]): void {
  if (new Set(values).size !== values.length) throw writingFailure('duplicate-evaluation-freshness-identities', 'evaluation.snapshot', 'Duplicate evaluation freshness identities');
}
/** Compare declared evidence pins only. Freshness never qualifies human quality or authenticates model execution. */
export function assessEvaluationFreshness(study: SnapshotStudy, currentInput?: unknown) {
  const snapshots = z.array(evaluationSnapshotSchema).parse(study.snapshots ?? []);
  unique(snapshots.map(s => s.sliceId));
  unique(snapshots.map(s => JSON.stringify([s.authorId, s.channel, s.consumer, s.language, s.model.id, s.profile.id, s.template.id])));
  const current = currentInput === undefined ? undefined : evaluationCurrentSchema.parse(currentInput);
  if (current) for (const kind of ['models', 'profiles', 'templates'] as const) unique(current[kind].map(p => p.id));
  const slices = snapshots.map(s => {
    unique(s.stimulusIds);
    const model = study.manifest.models.find(m => m.id === s.model.id);
    if (!model || evaluationHash(JSON.stringify(model)) !== s.model.sha256) throw writingFailure('snapshot-model-must-bind-the-evaluated-manifest-descriptor', 'evaluation.snapshot', 'Snapshot model must bind the evaluated manifest descriptor');
    if (!study.manifest.finalAuthorIds.includes(s.authorId)) throw writingFailure('snapshot-author-must-belong-to-the-final-study', 'evaluation.snapshot', 'Snapshot author must belong to the final study');
    if (s.stimulusIds.some(id => !study.stimuli.some(v => v.id === id && v.authorId === s.authorId && v.modelId === s.model.id))) throw writingFailure('snapshot-stimuli-must-bind-its-evaluated-author-and-model', 'evaluation.snapshot', 'Snapshot stimuli must bind its evaluated author and model');
    const reasons: string[] = [];
    if (!current) reasons.push('current-not-supplied');
    else for (const kind of ['model', 'profile', 'template'] as const) {
      const latest = current[`${kind}s`].find(p => p.id === s[kind].id);
      if (!latest) reasons.push(`${kind}-missing`);
      else if (latest.sha256 !== s[kind].sha256) reasons.push(`${kind}-changed`);
    }
    return { sliceId: s.sliceId, authorId: s.authorId, channel: s.channel, consumer: s.consumer, language: s.language,
      modelId: s.model.id, profileId: s.profile.id, templateId: s.template.id, stale: reasons.length > 0, reasons };
  });
  const covered = new Set(snapshots.flatMap(s => s.stimulusIds));
  const gaps = snapshots.length ? study.stimuli.filter(s => s.modelId !== null && !covered.has(s.id)).map(s => `stimulus-not-pinned:${s.id}`) : ['evaluation-snapshots-not-supplied'];
  return evaluationFreshnessSchema.parse({ status: 'advisory', gaps, slices, publicationGate: false });
}
