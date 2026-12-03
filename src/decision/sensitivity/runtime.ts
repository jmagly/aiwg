import { randomUUID } from 'node:crypto';
import { decisionInvocationFingerprint } from '../receipts.js';
import { artifactPin } from '../validate.js';
import type { RulesetResult } from '../types.js';
import { validateSensitivityPlan, validateSensitivityReport, SensitivityContractError } from './contract.js';
import type { SensitivityDigest, SensitivityPlan, SensitivityReport, SensitivityReportRow, SensitivityRuntimeRequest } from './types.js';
import { applyChanges, isNoChange } from './changes.js';
import { replayArtifacts, replayPolicy, dependsOnUnobservedOutcome } from './policy-replay.js';
import { defaultProbeState, probeRoot, validateInputs, probeSubjectDigest, requiresEvaluator, validateChangeTargets, enforceProbeLimits } from './preflight.js';
import { rowForResult, buildReport, failedPartialReport, rejectedReport } from './report.js';
import { spendResult, chargeUnusableResult, isRulesetResultShape, spendFailure, spendUnknownReserve, canSpendCall, exceedsBudget } from './resources.js';

export async function analyzeDecisionSensitivity(request: SensitivityRuntimeRequest): Promise<SensitivityReport> {
  let plan: SensitivityPlan;
  const runNonce = randomUUID();
  const warnings = ['not-causal-explanation', 'not-correctness-proof', 'not-action-authority'];
  try {
    plan = validateSensitivityPlan(request.plan);
  } catch (error) {
    if (error instanceof SensitivityContractError) return rejectedReport(request, ['sensitivity plan validation denied']);
    throw error;
  }
  try {
    validateInputs(plan, request, request.now?.() ?? Date.now());
    validateChangeTargets(plan, request);
  } catch (error) {
    if (error instanceof SensitivityContractError) return rejectedReport(request, error.details.length ? [...error.details] : [error.message]);
    throw error;
  }
  if (plan.mode === 'disabled') return rejectedReport(request, ['sensitivity plan is disabled']);
  // Every pre-inference rejection happens before the probe budget is charged: a rejected plan
  // performs no inference and discloses no boundary, so it does not consume the budget.
  if (plan.analysisKind === 'input-reevaluation' && !request.reevaluate && requiresEvaluator(plan, request)) {
    return rejectedReport(request, ['input reevaluation requires a host-supplied evaluator']);
  }
  try {
    enforceProbeLimits(plan, request.probeState ?? defaultProbeState, probeRoot(plan, request), request.now?.() ?? Date.now(),
      request.probeIdentity, probeSubjectDigest(request));
  } catch (error) {
    if (error instanceof SensitivityContractError) return rejectedReport(request, error.details.length ? [...error.details] : [error.message]);
    throw error;
  }
  const rows: SensitivityReportRow[] = [];
  const budget = { maxVariants: plan.budgets.maxVariants, processedVariants: 0, backendCalls: 0, tokens: 0, costMicros: 0, exhausted: false };
  const deadline = (request.now?.() ?? Date.now()) + plan.budgets.deadlineMs;
  const usedInvocations = new Set([request.sourceResult.spec.invocationId]);

  if (plan.analysisKind === 'input-reevaluation' && plan.baselineStability.enabled) {
    if (!request.reevaluate) return rejectedReport(request, ['input reevaluation requires a host-supplied evaluator']);
    for (let repeat = 0; repeat < plan.baselineStability.repeats; repeat += 1) {
      if (!canSpendCall(plan, request.sourceBinding, request.sourceResult, budget, deadline, request.now?.() ?? Date.now())) { budget.exhausted = true; break; }
      const variantId = `baseline-${repeat + 1}`;
      const input = structuredClone(request.sourceInput);
      const invocationId = freshInvocationId(plan, variantId, runNonce);
      const receiptFingerprint = expectedReceiptFingerprint(request, invocationId, input);
      try {
        ensureFreshBeforeDispatch(invocationId, receiptFingerprint, usedInvocations);
        ensureAuthorizationCurrent(plan, request);
      } catch (error) {
        if (error instanceof SensitivityContractError) return failedPartialReport(request, plan, rows, budget, warnings, error.message);
        throw error;
      }
      let result: RulesetResult;
      try {
        result = await request.reevaluate({ variantId, invocationId, receiptFingerprint, input, changes: [] });
      } catch (error) {
        if (!spendFailure(budget, error)) spendUnknownReserve(budget, warnings, request.sourceBinding, request.sourceResult);
        return failedPartialReport(request, plan, rows, budget, warnings, `baseline ${variantId} failed: ${sanitizeReason(error)}`);
      }
      if (!isRulesetResultShape(result)) {
        chargeUnusableResult(budget, warnings, request, result);
        return failedPartialReport(request, plan, rows, budget, warnings, `baseline ${variantId} returned a malformed result`);
      }
      try {
        const failure = validateReevaluationResult(request, result, variantId, invocationId, receiptFingerprint, input);
        if (failure) {
          spendResult(budget, result);
          return failedPartialReport(request, plan, rows, budget, warnings, failure);
        }
        rows.push(rowForResult({ plan, source: request.sourceResult, result, variantId: `baseline-${repeat + 1}`,
          kind: 'baseline-stability', inference: 'new-invocation', changes: [], invocationId }));
      } catch {
        chargeUnusableResult(budget, warnings, request, result);
        return failedPartialReport(request, plan, rows, budget, warnings, `baseline ${variantId} returned an unusable result`);
      }
      spendResult(budget, result);
      if (exceedsBudget(plan, budget)) { budget.exhausted = true; break; }
    }
  }

  for (const variant of plan.variants) {
    if (budget.exhausted) break;
    if (rows.filter(row => row.kind === 'variant' || row.kind === 'unchanged-control').length >= plan.budgets.maxVariants) {
      budget.exhausted = true; break;
    }
    if ((request.now?.() ?? Date.now()) >= deadline) { budget.exhausted = true; break; }
    const noChange = isNoChange(plan.analysisKind === 'policy-replay'
      ? { ruleset: request.sourceRuleset, binding: request.sourceBinding } : { input: request.sourceInput }, variant.changes);
    if (noChange) {
      rows.push(rowForResult({ plan, source: request.sourceResult, result: request.sourceResult, variantId: variant.id,
        kind: 'unchanged-control', inference: 'deduplicated-control', changes: variant.changes, invocationId: null }));
      budget.processedVariants += 1;
      continue;
    }
    if (plan.analysisKind === 'policy-replay') {
      const { ruleset, binding } = replayArtifacts(request.sourceRuleset, request.sourceBinding, variant.changes);
      const replay = replayPolicy(request.sourceResult, request.sourceBinding, ruleset, binding, request.sourceDefinitions ?? {}, request.sourceInput, variant.id);
      if (replay.unreplayable || dependsOnUnobservedOutcome(variant.changes, request.sourceBinding, request.sourceResult)) {
        // The row would depend on a target outcome that was never observed; it makes no sensitivity claim.
        rows.push(rowForResult({ plan, source: request.sourceResult, result: request.sourceResult, variantId: variant.id,
          kind: 'variant', inference: 'unreplayable', changes: variant.changes, invocationId: null,
          extraWarnings: ['unreplayable-unobserved-outcome'] }));
        if (!warnings.includes('unreplayable-rows-present')) warnings.push('unreplayable-rows-present');
      } else {
        rows.push(rowForResult({ plan, source: request.sourceResult, result: replay.result, variantId: variant.id,
          kind: 'variant', inference: 'reused-stored-evidence', changes: variant.changes, invocationId: null }));
      }
      budget.processedVariants += 1;
      continue;
    }
    if (!request.reevaluate) return rejectedReport(request, ['input reevaluation requires a host-supplied evaluator']);
    if (!canSpendCall(plan, request.sourceBinding, request.sourceResult, budget, deadline, request.now?.() ?? Date.now())) { budget.exhausted = true; break; }
    const input = applyChanges({ input: structuredClone(request.sourceInput) }, variant.changes).input;
    const invocationId = freshInvocationId(plan, variant.id, runNonce);
    const receiptFingerprint = expectedReceiptFingerprint(request, invocationId, input);
    try {
      ensureFreshBeforeDispatch(invocationId, receiptFingerprint, usedInvocations);
      ensureAuthorizationCurrent(plan, request);
    } catch (error) {
      if (error instanceof SensitivityContractError) return failedPartialReport(request, plan, rows, budget, warnings, error.message);
      throw error;
    }
    let result: RulesetResult;
    try {
      result = await request.reevaluate({ variantId: variant.id, invocationId, receiptFingerprint, input, changes: structuredClone(variant.changes) });
    } catch (error) {
      if (!spendFailure(budget, error)) spendUnknownReserve(budget, warnings, request.sourceBinding, request.sourceResult);
      return failedPartialReport(request, plan, rows, budget, warnings, `variant ${variant.id} failed: ${sanitizeReason(error)}`);
    }
    if (!isRulesetResultShape(result)) {
      chargeUnusableResult(budget, warnings, request, result);
      return failedPartialReport(request, plan, rows, budget, warnings, `variant ${variant.id} returned a malformed result`);
    }
    try {
      const failure = validateReevaluationResult(request, result, variant.id, invocationId, receiptFingerprint, input);
      if (failure) {
        spendResult(budget, result);
        return failedPartialReport(request, plan, rows, budget, warnings, failure);
      }
      rows.push(rowForResult({ plan, source: request.sourceResult, result, variantId: variant.id,
        kind: noChange ? 'unchanged-control' : 'variant', inference: 'new-invocation', changes: variant.changes, invocationId }));
    } catch {
      // For example a cyclic or non-serializable result: fail the run, never throw into the caller.
      chargeUnusableResult(budget, warnings, request, result);
      return failedPartialReport(request, plan, rows, budget, warnings, `variant ${variant.id} returned an unusable result`);
    }
    spendResult(budget, result);
    budget.processedVariants += 1;
    if (exceedsBudget(plan, budget)) { budget.exhausted = true; break; }
  }

  const report = buildReport(request, plan, rows, budget, warnings);
  validateSensitivityReport(report);
  return report;
}

function freshInvocationId(plan: SensitivityPlan, variantId: string, runNonce: string): string {
  return `sens-${plan.id}-${runNonce}-${variantId}`.slice(0, 160);
}

function expectedReceiptFingerprint(request: SensitivityRuntimeRequest, invocationId: string, input: unknown): SensitivityDigest {
  return decisionInvocationFingerprint({
    invocationId,
    value: input,
    definitions: request.sourceRuleset.spec.evaluations.map(evaluation => evaluation.decision),
    ruleset: artifactPin(request.sourceRuleset),
    binding: artifactPin(request.sourceBinding),
  }) as SensitivityDigest;
}

function ensureFreshBeforeDispatch(invocationId: string, receiptFingerprint: string, usedInvocations: Set<string>): void {
  if (usedInvocations.has(invocationId)) throw new SensitivityContractError('invocation was already used');
  usedInvocations.add(invocationId);
  if (!/^sha256:[a-f0-9]{64}$/.test(receiptFingerprint)) throw new SensitivityContractError('invalid reevaluation receipt fingerprint');
}

function validateReevaluationResult(
  request: SensitivityRuntimeRequest,
  result: RulesetResult,
  variantId: string,
  invocationId: string,
  receiptFingerprint: string,
  input: unknown,
): string | null {
  if (result.spec.invocationId !== invocationId) return `variant ${variantId} returned invocation ID that does not match the dispatched invocation`;
  if (result.spec.invocationId === request.sourceResult.spec.invocationId) return `variant ${variantId} reused the source invocation ID`;
  const actualFingerprint = decisionInvocationFingerprint({
    invocationId: result.spec.invocationId,
    value: input,
    definitions: request.sourceRuleset.spec.evaluations.map(evaluation => evaluation.decision),
    ruleset: artifactPin(request.sourceRuleset),
    binding: artifactPin(request.sourceBinding),
  });
  if (actualFingerprint !== receiptFingerprint) return `variant ${variantId} receipt fingerprint mismatch`;
  if (Object.values(result.spec.evaluations).some(evaluation => evaluation.spec.invocationId !== invocationId)) {
    return `variant ${variantId} returned an evaluation with the wrong invocation ID`;
  }
  if (Object.values(result.spec.evaluations).some(evaluation => evaluation.spec.attempts.length === 0)) {
    return `variant ${variantId} did not return complete attempt lineage`;
  }
  return null;
}

function sanitizeReason(_error: unknown): string {
  return 'reevaluation failed';
}

function ensureAuthorizationCurrent(plan: SensitivityPlan, request: SensitivityRuntimeRequest): void {
  const now = request.now?.() ?? Date.now();
  if (!Number.isFinite(now) || Date.parse(plan.authorization.expiresAt) <= now) {
    throw new SensitivityContractError('authorization expired before dispatch');
  }
}
