import { artifactPin } from '../validate.js';
import type { ArtifactPin, RulesetResult } from '../types.js';
import { sensitivityDigest } from './contract.js';
import { usage } from './resources.js';
import type { SensitivityChange, SensitivityDigest, SensitivityPlan, SensitivityRedactedChange, SensitivityReport, SensitivityReportRow, SensitivityRuntimeRequest } from './types.js';

export function rowForResult(input: {
  plan: SensitivityPlan;
  source: RulesetResult;
  result: RulesetResult;
  variantId: string;
  kind: SensitivityReportRow['kind'];
  inference: SensitivityReportRow['inference'];
  changes: readonly SensitivityChange[];
  invocationId: string | null;
  extraWarnings?: readonly string[];
}): SensitivityReportRow {
  const sourceReceipt = artifactPin(input.source);
  const resultDigest = sensitivityDigest(input.result);
  return {
    variantId: input.variantId,
    kind: input.kind,
    changes: input.changes.map(change => redactChange(input.plan, change)),
    inference: input.inference,
    sourceReceipt,
    counterfactualReceipt: input.inference === 'new-invocation' ? artifactPin(input.result) : null,
    resultDigest,
    freshInvocationId: input.invocationId,
    deltas: deltas(input.source, input.result),
    resourceUse: usage(input.source, input.result, input.inference),
    warnings: [...warningForResult(input.source, input.result), ...(input.extraWarnings ?? [])],
  };
}

function redactChange(plan: SensitivityPlan, change: SensitivityChange): SensitivityRedactedChange {
  return {
    path: change.path,
    valueDigest: sensitivityDigest(change.value),
    sensitivity: plan.pathDomains.find(domain => domain.path === change.path)?.sensitivity ?? 'restricted',
  };
}

function deltas(source: RulesetResult, result: RulesetResult): SensitivityReportRow['deltas'] {
  const sourceRules = source.spec.matchedRules;
  const resultRules = result.spec.matchedRules;
  return {
    outcomeChanged: sensitivityDigest(source.spec.outcome ?? null) !== sensitivityDigest(result.spec.outcome ?? null),
    acceptanceChanged: acceptanceDigest(source) !== acceptanceDigest(result),
    ruleChanged: sensitivityDigest(sourceRules) !== sensitivityDigest(resultRules),
    firstChangedRule: firstChanged(sourceRules, resultRules),
    distributionDistanceBps: distributionDistanceBps(source, result),
    status: result.spec.status,
    reason: result.spec.reason,
  };
}

function acceptanceDigest(result: RulesetResult): SensitivityDigest {
  return sensitivityDigest(Object.fromEntries(Object.entries(result.spec.evaluations)
    .map(([alias, evaluation]) => [alias, {
      status: evaluation.spec.status,
      reason: evaluation.spec.reason,
      acceptance: evaluation.spec.acceptance ?? null,
    }])));
}

function firstChanged(left: readonly string[], right: readonly string[]): string | null {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) if (left[index] !== right[index]) return right[index] ?? left[index] ?? null;
  return null;
}

function distributionDistanceBps(source: RulesetResult, result: RulesetResult): number | null {
  const distances = Object.entries(source.spec.evaluations).map(([alias, left]) => {
    const right = result.spec.evaluations[alias];
    const a = left.spec.uncertainty?.distribution;
    const b = right?.spec.uncertainty?.distribution;
    if (!a || !b) return null;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    const total = [...keys].reduce((sum, key) => sum + Math.abs((a[key] ?? 0) - (b[key] ?? 0)), 0) / 2;
    return Math.round(total * 10_000);
  }).filter((value): value is number => value !== null);
  return distances.length ? Math.max(...distances) : null;
}

function warningForResult(source: RulesetResult, result: RulesetResult): string[] {
  const warnings: string[] = [];
  if (result.spec.status !== source.spec.status) warnings.push('status-changed');
  if (result.spec.reason !== source.spec.reason) warnings.push('reason-changed');
  return warnings;
}

export function buildReport(
  request: SensitivityRuntimeRequest,
  plan: SensitivityPlan,
  rows: SensitivityReportRow[],
  budget: SensitivityReport['budget'],
  warnings: string[],
): SensitivityReport {
  const minimum = minimumThresholdChange(plan);
  const status = budget.exhausted ? rows.length ? 'partial' : 'budget-exhausted' : 'completed';
  const withoutDigest: Omit<SensitivityReport, 'digest'> = {
    schemaVersion: 'decision-sensitivity-report/v1',
    id: `${plan.id}-report`,
    plan: { id: plan.id, version: plan.version, digest: sensitivityDigest(plan) },
    tenantId: plan.tenantId,
    workspaceId: plan.workspaceId,
    projectId: plan.projectId,
    sourceSubject: structuredClone(plan.sourceSubject),
    analysisKind: plan.analysisKind,
    semantics: 'associative-sensitivity-not-causal',
    actionAuthorization: 'not-authorized',
    status,
    generatedAt: request.generatedAt,
    privacy: { redaction: plan.privacy.redaction, summaryPrecisionBps: plan.privacy.summaryPrecisionBps },
    retention: structuredClone(plan.retention),
    budget,
    baseline: {
      resultRef: artifactPin(request.sourceResult),
      outcomeDigest: sensitivityDigest(request.sourceResult.spec.outcome ?? null),
      status: request.sourceResult.spec.status,
      reason: request.sourceResult.spec.reason,
    },
    rows,
    summary: {
      totalRows: rows.length,
      changedOutcomes: rows.filter(row => row.deltas.outcomeChanged).length,
      changedAcceptance: rows.filter(row => row.deltas.acceptanceChanged).length,
      changedRules: rows.filter(row => row.deltas.ruleChanged).length,
      minimumThresholdChangeBps: minimum,
    },
    warnings,
  };
  return { ...withoutDigest, digest: sensitivityDigest(withoutDigest) };
}

export function failedPartialReport(
  request: SensitivityRuntimeRequest,
  plan: SensitivityPlan,
  rows: SensitivityReportRow[],
  budget: SensitivityReport['budget'],
  warnings: string[],
  reason: string,
): SensitivityReport {
  budget.exhausted = true;
  const report = buildReport(request, plan, rows, budget, [...warnings, 'partial-failure', reason]);
  const { digest: _digest, ...payload } = report;
  const status: SensitivityReport['status'] = rows.length ? 'partial' : 'failed';
  return { ...payload, status, digest: sensitivityDigest({ ...payload, status }) };
}

function minimumThresholdChange(plan: SensitivityPlan): number | null {
  const values = plan.variants.flatMap(variant => variant.changes.map(change => change.value))
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (values.length < 2 || plan.privacy.differencing === 'deny') return null;
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  const distances = sorted.slice(1).map((value, index) => value - sorted[index]!);
  const raw = Math.min(...distances);
  return Math.ceil(raw / plan.privacy.summaryPrecisionBps) * plan.privacy.summaryPrecisionBps;
}

export function rejectedReport(request: SensitivityRuntimeRequest, reasons: string[]): SensitivityReport {
  const plan = request.plan;
  const budget = { maxVariants: plan.budgets.maxVariants, processedVariants: 0, backendCalls: 0, tokens: 0, costMicros: 0, exhausted: false };
  const withoutDigest: Omit<SensitivityReport, 'digest'> = {
    schemaVersion: 'decision-sensitivity-report/v1',
    id: `${plan.id}-report`,
    plan: { id: plan.id, version: plan.version, digest: sensitivityDigest(plan) },
    tenantId: plan.tenantId,
    workspaceId: plan.workspaceId,
    projectId: plan.projectId,
    sourceSubject: structuredClone(plan.sourceSubject),
    analysisKind: plan.analysisKind,
    semantics: 'associative-sensitivity-not-causal',
    actionAuthorization: 'not-authorized',
    status: 'rejected',
    generatedAt: request.generatedAt,
    privacy: { redaction: plan.privacy.redaction, summaryPrecisionBps: plan.privacy.summaryPrecisionBps },
    retention: structuredClone(plan.retention),
    budget,
    baseline: {
      resultRef: safePin(request.sourceResult),
      outcomeDigest: sensitivityDigest(request.sourceResult?.spec?.outcome ?? null),
      status: request.sourceResult?.spec?.status ?? 'error',
      reason: request.sourceResult?.spec?.reason ?? 'invalid-definition',
    },
    rows: [],
    summary: { totalRows: 0, changedOutcomes: 0, changedAcceptance: 0, changedRules: 0, minimumThresholdChangeBps: null },
    warnings: ['rejected-before-inference', ...reasons.map(reason => reason.replace(/[^\w .:/-]/g, ''))],
  };
  return { ...withoutDigest, digest: sensitivityDigest(withoutDigest) };
}

function safePin(value: unknown): ArtifactPin {
  try { return artifactPin(value as RulesetResult); }
  catch { return { id: 'invalid', version: '0.0.0', digest: `sha256:${'0'.repeat(64)}` }; }
}
