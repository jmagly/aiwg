import type { DecisionBinding, RulesetResult } from '../types.js';
import type { SensitivityPlan, SensitivityReport, SensitivityReportRow, SensitivityRuntimeRequest } from './types.js';

export function usage(_source: RulesetResult, result: RulesetResult, inference: SensitivityReportRow['inference']): SensitivityReportRow['resourceUse'] {
  if (inference !== 'new-invocation') return { backendCalls: 0, tokens: 0, costMicros: 0 };
  const attempts = Object.values(result.spec.evaluations).flatMap(evaluation => evaluation.spec.attempts);
  // Attempt ordinals and model names repeat across invocations; every attempt in a fresh
  // invocation is new spend even when it uses exactly the source's target.
  const newAttempts = attempts;
  return {
    backendCalls: newAttempts.length,
    tokens: newAttempts.reduce((sum, attempt) => sum + usageNumber(attempt.usage.inputTokens) + usageNumber(attempt.usage.outputTokens), 0),
    costMicros: Math.round(newAttempts.reduce((sum, attempt) => sum + usageNumber(attempt.usage.costUsd), 0) * 1_000_000),
  };
}

export function spendResult(budget: SensitivityReport['budget'], result: RulesetResult): void {
  const attempts = Object.values(result.spec.evaluations).flatMap(evaluation => evaluation.spec.attempts);
  budget.backendCalls += attempts.length;
  budget.tokens += attempts.reduce((sum, attempt) => sum + usageNumber(attempt.usage.inputTokens) + usageNumber(attempt.usage.outputTokens), 0);
  budget.costMicros += Math.round(attempts.reduce((sum, attempt) => sum + usageNumber(attempt.usage.costUsd), 0) * 1_000_000);
}

export function exceedsBudget(plan: SensitivityPlan, budget: SensitivityReport['budget']): boolean {
  return budget.backendCalls > plan.budgets.maxBackendCalls || budget.tokens > plan.budgets.maxTokens
    || budget.costMicros > plan.budgets.maxCostMicros;
}

/** Spend can be read from a value only when every evaluation carries attempts with usage objects. */
function hasAttemptLineage(value: unknown): value is RulesetResult {
  const spec = isRecord(value) ? value.spec : undefined;
  if (!isRecord(spec) || !isRecord(spec.evaluations)) return false;
  return Object.values(spec.evaluations).every(evaluation => isRecord(evaluation) && isRecord(evaluation.spec)
    && Array.isArray(evaluation.spec.attempts)
    && evaluation.spec.attempts.every(attempt => isRecord(attempt) && isRecord(attempt.usage)
      && validUsage(attempt.usage.inputTokens) && validUsage(attempt.usage.outputTokens) && validUsage(attempt.usage.costUsd)));
}

function validUsage(value: unknown): boolean {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

/** Non-negative finite usage; anything else contributes nothing (validated results never reach this). */
function usageNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function chargeUnusableResult(budget: SensitivityReport['budget'], warnings: string[], request: SensitivityRuntimeRequest, value: unknown): void {
  if (hasAttemptLineage(value)) spendResult(budget, value);
  else spendUnknownReserve(budget, warnings, request.sourceBinding, request.sourceResult);
}

/** A returned reevaluation must have the fields the validator and row builder read. */
export function isRulesetResultShape(value: unknown): value is RulesetResult {
  if (!hasAttemptLineage(value)) return false;
  const metadata = (value as unknown as Record<string, unknown>).metadata;
  if (!isRecord(metadata) || typeof metadata.id !== 'string' || typeof metadata.version !== 'string') return false;
  const spec = value.spec as unknown as Record<string, unknown>;
  return typeof spec.invocationId === 'string' && typeof spec.status === 'string' && typeof spec.reason === 'string'
    && Array.isArray(spec.matchedRules) && spec.matchedRules.every(rule => typeof rule === 'string')
    && Object.values(value.spec.evaluations).every(evaluation => typeof evaluation.spec.invocationId === 'string');
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Charges host-supplied spend evidence from a failed reevaluation; returns false when there is none. */
export function spendFailure(budget: SensitivityReport['budget'], error: unknown): boolean {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const result = record.result;
  if (hasAttemptLineage(result)) {
    spendResult(budget, result);
    return true;
  }
  const resourceUse = record.resourceUse ?? record.sensitivitySpend;
  if (!resourceUse || typeof resourceUse !== 'object') return false;
  const usage = resourceUse as Partial<SensitivityReportRow['resourceUse']>;
  if (![usage.backendCalls, usage.tokens, usage.costMicros]
    .every(value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) return false;
  budget.backendCalls += integerUsage(usage.backendCalls);
  budget.tokens += integerUsage(usage.tokens);
  budget.costMicros += integerUsage(usage.costMicros);
  return true;
}

// A throw without spend evidence may still have reached the backend. Unknown spend is not zero:
// charge the pre-dispatch reservation and flag the figures as a conservative reservation.
export function spendUnknownReserve(budget: SensitivityReport['budget'], warnings: string[], binding: DecisionBinding, source: RulesetResult): void {
  const reserve = reevaluationReserve(binding, source);
  budget.backendCalls += reserve.backendCalls;
  budget.tokens += reserve.tokens;
  budget.costMicros += reserve.costMicros;
  if (!warnings.includes('spend-unknown-reserved')) warnings.push('spend-unknown-reserved');
}

function integerUsage(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function canSpendCall(plan: SensitivityPlan, binding: DecisionBinding, source: RulesetResult,
  budget: SensitivityReport['budget'], deadline: number, now: number): boolean {
  const reserve = reevaluationReserve(binding, source);
  return now < deadline && budget.backendCalls + reserve.backendCalls <= plan.budgets.maxBackendCalls
    && budget.tokens + reserve.tokens <= plan.budgets.maxTokens && budget.costMicros + reserve.costMicros <= plan.budgets.maxCostMicros
    && budget.backendCalls < plan.budgets.maxBackendCalls && budget.tokens < plan.budgets.maxTokens
    && budget.costMicros < plan.budgets.maxCostMicros;
}

function reevaluationReserve(binding: DecisionBinding, source: RulesetResult): Pick<SensitivityReport['budget'], 'backendCalls' | 'tokens' | 'costMicros'> {
  const evaluationCount = Math.max(1, Object.keys(source.spec.evaluations).length, Object.keys(binding.spec.evaluations).length);
  const attempts = Math.max(1, binding.spec.maxAttempts) * evaluationCount;
  const sourceAttempts = Object.values(source.spec.evaluations).flatMap(evaluation => evaluation.spec.attempts);
  const perAttemptTokens = Math.max(0, ...sourceAttempts.map(attempt => usageNumber(attempt.usage.inputTokens) + usageNumber(attempt.usage.outputTokens)));
  const perAttemptCostMicros = Math.max(0, ...sourceAttempts.map(attempt => Math.round(usageNumber(attempt.usage.costUsd) * 1_000_000)));
  return { backendCalls: attempts, tokens: attempts * perAttemptTokens, costMicros: attempts * perAttemptCostMicros };
}

