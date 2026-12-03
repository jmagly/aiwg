import { assertArtifactPin, validateAgainstSchema, validateBinding, validateRuleset } from '../validate.js';
import type { JsonValue } from '../types.js';
import { sensitivityDigest, SensitivityContractError } from './contract.js';
import { applyChanges, assertPointerTarget, changeIsEffective, isNoChange } from './changes.js';
import { replayArtifacts } from './policy-replay.js';
import type { SensitivityPlan, SensitivityProbeIdentity, SensitivityProbeState, SensitivityRuntimeRequest } from './types.js';

// The implicit state is a process-local safety net, not durable storage. When it is full it fails
// closed instead of evicting live limit state; only counters from windows before the current one
// are evicted. Production hosts must supply durable, non-resettable probe state.
const DEFAULT_PROBE_STATE_MAX_ENTRIES = 512;
const DEFAULT_PROBE_STATE_MAX_ENTRIES_PER_PRINCIPAL = 64;
const DEFAULT_PROBE_WINDOW_MS = 3_600_000;
export const defaultProbeState: Required<Pick<SensitivityProbeState, 'reportsByWindow' | 'pathCounts'>> = {
  reportsByWindow: new Map(), pathCounts: new Map(),
};

export function probeRoot(plan: SensitivityPlan, request: SensitivityRuntimeRequest): unknown {
  return plan.analysisKind === 'policy-replay'
    ? { ruleset: request.sourceRuleset, binding: request.sourceBinding } : { input: request.sourceInput };
}

export function validateInputs(plan: SensitivityPlan, request: SensitivityRuntimeRequest, now: number): void {
  assertArtifactPin(request.sourceRuleset, plan.source.ruleset, 'sensitivity source ruleset');
  assertArtifactPin(request.sourceBinding, plan.source.binding, 'sensitivity source binding');
  assertArtifactPin(request.sourceResult, plan.source.result, 'sensitivity source result');
  validateRuleset(request.sourceRuleset);
  validateBinding(request.sourceBinding, request.sourceRuleset);
  if (request.sourceResult.spec.invocationId.length === 0) throw new SensitivityContractError('source result must have an invocation ID');
  if (Date.parse(plan.authorization.expiresAt) <= now) {
    throw new SensitivityContractError('sensitivity authorization is expired', 'semantic', ['authorization expired']);
  }
  try {
    validateAgainstSchema(request.sourceRuleset.spec.inputSchema, request.sourceInput, 'sensitivity source input');
  } catch {
    throw new SensitivityContractError('sensitivity source input does not match the ruleset input schema', 'semantic',
      ['source input does not match the ruleset input schema']);
  }
  const identity = request.probeIdentity as Partial<SensitivityProbeIdentity> | undefined;
  const fields = ['tenantId', 'workspaceId', 'projectId', 'principalId'] as const;
  if (!identity || typeof identity !== 'object' || fields.some(field => typeof identity[field] !== 'string' || identity[field]!.length === 0)) {
    throw new SensitivityContractError('sensitivity probe identity is missing', 'semantic', ['probe identity is missing; the host must supply it']);
  }
  if (identity.tenantId !== plan.tenantId || identity.workspaceId !== plan.workspaceId || identity.projectId !== plan.projectId
    || identity.principalId !== plan.actor.principalId) {
    throw new SensitivityContractError('sensitivity probe identity does not match the plan', 'semantic', ['probe identity does not match the plan']);
  }
}

// The probed subject is the decision input under the canonical ruleset and binding content.
// Caller-chosen metadata (id, version, description) is not part of the key: renaming an
// otherwise identical artifact must not mint a new budget for re-evaluating the same input.
// Any change to the evaluated spec does mint one, and the binding's ruleset pin is normalized
// to the canonical ruleset digest so a re-pinned rename cannot mint a budget either.
// The caller-supplied result artifact is not part of the key: re-pinning a cosmetically
// different result must not mint a new budget for re-evaluating the same input.
export function probeSubjectDigest(request: SensitivityRuntimeRequest): string {
  const ruleset = subjectArtifact(request.sourceRuleset);
  const binding = {
    apiVersion: request.sourceBinding.apiVersion,
    kind: request.sourceBinding.kind,
    spec: { ...request.sourceBinding.spec, ruleset: { digest: sensitivityDigest(ruleset) } },
  };
  return sensitivityDigest({
    input: request.sourceInput as JsonValue,
    ruleset,
    binding,
  });
}

// Canonical policy content for subject identity: apiVersion, kind and spec only.
// Decision-definition renames that alter the ruleset spec still mint distinct subjects.
function subjectArtifact(artifact: { apiVersion: string; kind: string; spec: unknown }): unknown {
  return { apiVersion: artifact.apiVersion, kind: artifact.kind, spec: artifact.spec };
}

export function requiresEvaluator(plan: SensitivityPlan, request: SensitivityRuntimeRequest): boolean {
  return plan.baselineStability.enabled || plan.variants.some(variant => !isNoChange({ input: request.sourceInput }, variant.changes));
}

export function validateChangeTargets(plan: SensitivityPlan, request: SensitivityRuntimeRequest): void {
  const root = plan.analysisKind === 'policy-replay'
    ? { ruleset: request.sourceRuleset, binding: request.sourceBinding } : { input: request.sourceInput };
  for (const variant of plan.variants) for (const change of variant.changes) assertPointerTarget(root, change.path);
  // Validate the entire closed batch before even a baseline control can reach the evaluator.
  // Schema diagnostics may include private values, so expose only a fixed failure category.
  for (const variant of plan.variants) {
    try {
      if (plan.analysisKind === 'policy-replay') {
        replayArtifacts(request.sourceRuleset, request.sourceBinding, variant.changes);
      } else {
        const projected = applyChanges({ input: structuredClone(request.sourceInput) }, variant.changes).input;
        validateAgainstSchema(request.sourceRuleset.spec.inputSchema, projected, 'sensitivity variant input');
      }
    } catch {
      throw new SensitivityContractError('variant does not match the declared schema');
    }
  }
}

export function enforceProbeLimits(
  plan: SensitivityPlan,
  state: SensitivityRuntimeRequest['probeState'],
  root: unknown,
  now: number,
  identity: SensitivityProbeIdentity,
  subjectDigest: string,
): void {
  const reportsByWindow = state?.reportsByWindow ?? new Map<string, number>();
  const pathCounts = state?.pathCounts ?? new Map<string, number>();
  if (state && !state.reportsByWindow) state.reportsByWindow = reportsByWindow;
  if (state && !state.pathCounts) state.pathCounts = pathCounts;
  // The window comes from the host clock and host-owned duration. plan.probeControl.windowId is a
  // descriptive label only: the plan author cannot pick a fresh window to reset the budget.
  const windowMs = state?.windowMs ?? DEFAULT_PROBE_WINDOW_MS;
  if (!Number.isSafeInteger(windowMs) || windowMs <= 0 || !Number.isFinite(now)) {
    throw new SensitivityContractError('sensitivity probe window is invalid', 'semantic', ['probe window is invalid']);
  }
  const window = Math.floor(now / windowMs);
  // Counters are keyed on the host-authenticated identity and the pinned source result, never on
  // plan-authored tenant, principal or subjectRef fields, so rotating those cannot mint a budget.
  const principal = [identity.tenantId, identity.workspaceId, identity.projectId, identity.principalId];
  const reportKey = JSON.stringify([window, ...principal, subjectDigest]);
  const reports = reportsByWindow.get(reportKey) ?? 0;
  if (reports >= plan.probeControl.maxReportsPerWindow) throw new SensitivityContractError('sensitivity probe report limit exceeded', 'semantic', ['probe report limit exceeded']);
  const charges = changedProbePaths(plan).map(path => ({
    path,
    key: JSON.stringify([window, ...principal, subjectDigest, path]),
    increments: plan.variants.reduce((sum, variant) => sum + (variant.changes.some(change => change.path === path && changeIsEffective(root, change)) ? 1 : 0), 0),
  })).filter(charge => charge.increments > 0);
  for (const charge of charges) {
    if ((pathCounts.get(charge.key) ?? 0) + charge.increments > plan.probeControl.maxPerPrincipalSubjectPath) {
      throw new SensitivityContractError('sensitivity path probe limit exceeded', 'semantic', [`probe path limit exceeded: ${charge.path}`]);
    }
  }
  const perPrincipal = state?.maxEntriesPerPrincipal ?? DEFAULT_PROBE_STATE_MAX_ENTRIES_PER_PRINCIPAL;
  if (!Number.isSafeInteger(perPrincipal) || perPrincipal <= 0) {
    throw new SensitivityContractError('sensitivity probe principal quota is invalid', 'semantic', ['probe principal quota is invalid']);
  }
  if (state === defaultProbeState) {
    evictExpiredWindows(reportsByWindow, window);
    evictExpiredWindows(pathCounts, window);
  }
  const newReportKeys = reportsByWindow.has(reportKey) ? 0 : 1;
  const newPathKeys = charges.filter(charge => !pathCounts.has(charge.key)).length;
  // Applies to host-supplied state too: one principal cannot mint unbounded subjects in a window.
  if (principalEntries(reportsByWindow, principal, window) + newReportKeys > perPrincipal
    || principalEntries(pathCounts, principal, window) + newPathKeys > perPrincipal) {
    throw new SensitivityContractError('sensitivity probe principal quota exhausted', 'semantic',
      ['probe principal quota exhausted for this window']);
  }
  if (state === defaultProbeState) {
    if (reportsByWindow.size + newReportKeys > DEFAULT_PROBE_STATE_MAX_ENTRIES
      || pathCounts.size + newPathKeys > DEFAULT_PROBE_STATE_MAX_ENTRIES) {
      throw new SensitivityContractError('sensitivity probe state capacity exhausted', 'semantic',
        ['probe state capacity exhausted; supply durable probe state']);
    }
  }
  // Charge only after every check has passed.
  reportsByWindow.set(reportKey, reports + 1);
  for (const charge of charges) pathCounts.set(charge.key, (pathCounts.get(charge.key) ?? 0) + charge.increments);
}

function principalEntries(map: Map<string, number>, principal: readonly string[], window: number): number {
  let count = 0;
  for (const key of map.keys()) {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { continue; }
    if (!Array.isArray(parts) || parts[0] !== window) continue;
    if (principal.every((value, index) => parts[index + 1] === value)) count += 1;
  }
  return count;
}

function evictExpiredWindows(map: Map<string, number>, currentWindow: number): void {
  for (const key of [...map.keys()]) {
    let window: unknown;
    try { window = (JSON.parse(key) as unknown[])[0]; } catch { continue; }
    if (typeof window === 'number' && window < currentWindow) map.delete(key);
  }
}

function changedProbePaths(plan: SensitivityPlan): string[] {
  return [...new Set(plan.variants.flatMap(variant => variant.changes.map(change => change.path)))];
}

