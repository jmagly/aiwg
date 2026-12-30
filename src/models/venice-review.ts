// Pi is the execution adapter. The public Venice catalog supplies review order,
// never evidence that a particular Pi account can run a model.
import { isVeniceModel } from './worker-receipts.mjs';
import { loadProviderModelCatalog } from './catalog-policy.js';
import type { WorkerDataPolicy, WorkerPolicyDiagnostic } from './types.js';

export { isVeniceModel };

const reviewRoles = new Set(['judge', 'cross-check', 'impartial-review']);
const anthropic = /(?:^|[^a-z0-9])(?:anthropic|claude(?:code)?|sonnet|opus|haiku)(?:$|[^a-z])/i;

// Projects may map a review task directly to a base role.
export function isReviewTask(task: string | undefined): boolean {
  return task === 'review' || (task !== undefined && reviewRoles.has(task));
}

export function isAnthropicReview(role: string | undefined, ...identities: string[]): boolean {
  return isReviewTask(role) && identities.some(value => anthropic.test(value));
}

export function veniceReviewModel(model: string) {
  if (!model.startsWith('venice/')) return undefined;
  return loadProviderModelCatalog().providers.pi?.reviewModels?.find(entry =>
    entry.id === model && entry.id === `venice/${entry.snapshot.id}`);
}

/** Check both identities even when a project permits non-exact pins. */
export function reviewRestriction({ role, baseRole, provider, model, apiModel, family,
  data, dataClass, projectDataClasses, reviewTask, adapterProvider }: {
  role?: string; baseRole?: string; provider: string; model: string; apiModel: string; family?: string;
  data: WorkerDataPolicy; dataClass?: string; projectDataClasses?: string[]; reviewTask?: boolean; adapterProvider?: string;
}): WorkerPolicyDiagnostic | undefined {
  const review = role !== undefined && reviewRoles.has(role);
  const denied = (message: string): WorkerPolicyDiagnostic =>
    ({ code: 'OG_MODEL_UNAPPROVED', pointer: '/worker/id', message });
  if (isAnthropicReview(reviewTask ? 'review' : role, provider, model, apiModel, family ?? '', adapterProvider ?? '')) {
    return denied('Anthropic models are excluded from review workers');
  }
  if (!isVeniceModel(provider, model) && !isVeniceModel(provider, apiModel)) return;
  if (!review || baseRole !== 'reasoning' || provider !== 'venice' || model !== apiModel || !veniceReviewModel(model)) {
    return denied('Venice requires an exact registered Pi model and a reasoning review role');
  }
  // A private hosted model still processes data remotely, regardless of an
  // installation reporting local or unknown processing.
  if (!dataClass || !projectDataClasses?.includes(dataClass)) {
    return { code: 'OG_DATA_POLICY', pointer: '/request/dataClass', message: 'Remote Venice processing requires an explicit project data class' };
  }
  if (!data.allowedProcessing?.includes('remote')) {
    return { code: 'OG_DATA_POLICY', pointer: '/worker/dataUse', message: 'Data policy excludes remote Venice processing' };
  }
  return undefined;
}

/** Prefer other eligible workers. Within Venice, keep catalog order across
 * strategies and preserve the configured effort ladder for each model. */
export function rankReviewWorkers(choices: { reviewRank?: number }[]): void {
  if (choices.some(choice => choice.reviewRank !== undefined)) {
    choices.sort((a, b) => (a.reviewRank ?? 0) - (b.reviewRank ?? 0));
  }
}
