// Expose schema issue codes and known report fields without supplied values or keys.
import { ZodError } from 'zod';
import { WritingValidationError } from './writing-errors.js';

const fields = new Set('manifest preregistration bootstrap calibration current authorId judgeId stimulusId documentId id modelId packetId heldoutDocumentId taskId acceptedBy action applied assignments attested authorAcceptance authorIds budget budgetUsed cacheEpoch channel choice code collectionStartedAt completedAt conditionId confidence controls correctionIds createdAt ctx decoding delivered deliveredTo developmentAuthorIds dimension direction documents duplicatePolicy evaluation examples excluded execution extractionModelIds fallback finalAuthorIds finalDataNotAccessed gaps hostedVersion humanJudges humanLabels independentOfFinalData inputs items iterations judgeLabels judges kind label language length lengthPolicy limit matched maxLengthRatio maxOutputTokens measurement method metric minAgreement minKappa minPairs model modelPrompt models modes operation outcome output packets path pilot pilotCompletedAt plannedAuthors primaryOutcomes privateKeyMap profile profiles provider publicationGate ratings ratio reason reasons registeredAt revision role rubric sampleCount schemaVersion seed selected selections selectorAblations sha256 slices snapshots split stale state status stimuli stimulusIds strategy suppliedByAuthor temperature templates threshold thresholds tie tokenizerId tokenizerVersion topP unit used validated validators value version voluntaryStrata words workflow'.split(' '));

export function reportValidationError(error: unknown, field: string): WritingValidationError | undefined {
  if (!(error instanceof ZodError)) return undefined;
  return new WritingValidationError(error.issues.map(issue => ({
    code: 'schema', reason: `schema-${issue.code}`,
    field: [field, ...issue.path.map(part => typeof part === 'number' ? String(part) : fields.has(String(part)) ? String(part) : '[field]')].join('.'),
    message: 'Invalid report field; supplied values are omitted.',
  })));
}
