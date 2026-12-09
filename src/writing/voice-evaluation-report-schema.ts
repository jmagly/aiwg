import { z } from 'zod';
import { integer } from '../schema/zod-validation.mjs';
import { EVALUATION_DIMENSIONS, evaluationManifestSchema } from './voice-evaluation.js';
import { evaluationControlScoreSchema } from './voice-evaluation-metrics.js';
import { evaluationFreshnessSchema } from './voice-evaluation-freshness.js';
const count = integer().nonnegative();
const nullable = z.number().finite().nullable();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const bootstrap = z.strictObject({ estimate: nullable, interval: z.array(z.number().finite()).length(2).nullable(), authors: count, excludedAuthors: count, method: z.literal('author-cluster-percentile') });
const stratum = z.strictObject({ axis: z.string(), value: z.string(), dimension: z.string(), missing: count, ...bootstrap.shape });
const role = z.enum(['author', 'reader']);
const human = z.strictObject({ role, dimension: z.enum(EVALUATION_DIMENSIONS), judgeKind: z.enum(['unknown', 'human', 'model']), missingnessCompleteness: z.enum(['unknown', 'declared-assignments']) });
export const evaluationCalibrationResultSchema = z.strictObject({
  schemaVersion: z.literal(1), status: z.enum(['advisory', 'insufficient', 'threshold-met', 'threshold-not-met']),
  judge: evaluationManifestSchema.shape.models.element,
  rubric: z.strictObject({ version: z.string(), sha256: hash, dimension: z.enum(EVALUATION_DIMENSIONS) }),
  evidencePacketSha256: hash, humanReferenceSha256: hash,
  groups: z.array(z.strictObject({ role, length: z.enum(['all', 'matched', 'unmatched']), paired: count, uniqueComparisons: count,
    missing: count, ties: count, agreement: nullable, kappa: nullable, disagreementIds: z.array(z.string()), uncertainty: bootstrap })),
  positionBias: z.strictObject({ humanPicksFirstRate: nullable, judgePicksFirstRate: nullable }),
  orderSwaps: z.strictObject({ comparisons: count, humanInconsistent: count, judgeInconsistent: count }),
  selfPreference: z.strictObject({ eligible: count, judgeOwnFamilyRate: nullable, humanOwnFamilyRate: nullable, excess: nullable }),
  humanQualityValidated: z.literal(false), publicationGate: z.literal(false), authorshipCertification: z.literal(false),
});
export const evaluationReportSchema = z.strictObject({
  schemaVersion: z.literal(1), status: z.literal('advisory'),
  design: z.strictObject({ designComplete: z.boolean(), gaps: z.array(z.string()), humanEvaluation: z.literal('not-established'), qualityVerdict: z.literal('not-established') }),
  reevaluation: evaluationFreshnessSchema.optional(),
  selectorAblations: z.strictObject({ complete: z.boolean(), gaps: z.array(z.string()) }),
  controls: z.array(z.strictObject({ metricVersion: z.string(), observations: z.array(evaluationControlScoreSchema), sameAuthorDifferentTopic: nullable, differentAuthorSameTopic: nullable, authorMinusTopic: nullable, topicLeakageSignal: z.boolean().nullable(), missing: count, publicationGate: z.literal(false) })),
  diversity: z.strictObject({ metricVersion: z.literal('surface-style-v1'), comparisons: count, strata: z.array(stratum.extend({ observations: count })), calibration: z.literal('not-established'), authorshipCertification: z.literal(false), publicationGate: z.literal(false) }),
  humanSummaries: z.array(human.extend({ observed: count, missing: count, ties: count, mean: nullable })),
  humanStrata: z.array(stratum.extend(human.shape)), calibration: evaluationCalibrationResultSchema.nullable(),
  limitations: z.array(z.string()), publicationGate: z.literal(false), authorshipCertification: z.literal(false),
});
