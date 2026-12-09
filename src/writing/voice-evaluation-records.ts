import { z } from 'zod';
import { dateTime, integer } from '../schema/zod-validation.mjs';
import { EVALUATION_DIMENSIONS, evaluationManifestSchema, preregistrationSchema, stimulusSchema } from './voice-evaluation.js';

import { evaluationSnapshotSchema } from './voice-evaluation-freshness.js';

const id = z.string().min(1).max(120);
const text = z.string().min(1);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const role = z.enum(['author', 'reader']);
export const evaluationBootstrapSchema = z.strictObject({ seed: text, iterations: integer().min(2), confidence: z.number().gt(0).lt(1) });
const assignment = z.strictObject({ stimulusId: id, judgeId: id, role, dimension: z.enum(EVALUATION_DIMENSIONS) });
const rating = assignment.extend({ authorId: id, value: z.number().finite().nullable(), missingReason: text.optional(), tie: z.boolean() });
export const evaluationStudySchema = z.strictObject({
  schemaVersion: z.literal(1), manifest: evaluationManifestSchema, preregistration: preregistrationSchema,
  selectorAblations: z.array(z.strictObject({ authorId: id, strategy: z.enum(['random', 'style-varied', 'length-matched', 'topic-matched']), sampleCount: integer().positive(), selectorPoliciesSha256: hash,
    budget: z.strictObject({ limit: integer().positive(), used: integer().nonnegative(), tokenizerId: text, tokenizerVersion: text }), })).optional(),
  snapshots: z.array(evaluationSnapshotSchema).optional(),
  stimuli: z.array(stimulusSchema), ratings: z.array(rating), assignments: z.array(assignment), bootstrap: evaluationBootstrapSchema,
});
export type EvaluationStudy = z.infer<typeof evaluationStudySchema>;
const packet = z.strictObject({ packetId: id, role, length: z.strictObject({ words: z.array(integer().nonnegative()).length(2), ratio: z.number().nonnegative(), matched: z.boolean() }), items: z.array(z.strictObject({ label: z.enum(['option-1', 'option-2']), text })).length(2) });
const key = z.strictObject({ packetId: id, judgeId: id, role, items: z.array(z.strictObject({ label: z.enum(['option-1', 'option-2']), stimulus: stimulusSchema })).length(2) });
export const evaluationBlindSchema = z.strictObject({
  schemaVersion: z.literal(1), seed: text, maxLengthRatio: z.number().gte(1), lengthPolicy: z.enum(['flag', 'drop']),
  packets: z.array(packet), privateKeyMap: z.array(key), privateKeySha256: hash,
  excluded: z.array(id), balance: text,
});
export type EvaluationBlindReview = z.infer<typeof evaluationBlindSchema>;
const label = z.strictObject({ packetId: id, choice: z.enum(['option-1', 'option-2', 'tie']).nullable(), missingReason: text.optional() });
export const evaluationCalibrationSchema = z.strictObject({
  schemaVersion: z.literal(1), createdAt: dateTime(), collectionStartedAt: dateTime(),
  manifestSha256: hash, evidencePacketSha256: hash, humanReferenceSha256: hash,
  humanPacketSha256: hash, judgePacketSha256: hash, independentOfFinalData: z.literal(true),
  rubric: z.strictObject({ version: text, sha256: hash, dimension: z.enum(EVALUATION_DIMENSIONS) }),
  judgeId: id, blind: evaluationBlindSchema, humanLabels: z.array(label), judgeLabels: z.array(label),
  threshold: z.strictObject({ registeredAt: dateTime(), pilotSha256: hash, pilotCompletedAt: dateTime(), minPairs: integer().positive(), minAgreement: z.number().min(0).max(1), minKappa: z.number().min(-1).max(1) }).nullable(),
  bootstrap: evaluationBootstrapSchema,
});
export type EvaluationCalibration = z.infer<typeof evaluationCalibrationSchema>;
