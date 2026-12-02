import { artifactDigest } from './validate.js';
import { contextLivePreregistration, type ContextLiveApproval, type ContextLiveCorpus } from './context-live-qualification.js';
import { egressLivePreregistration, egressMaxRetriesPerRun, egressLiveReservationMicros, type EgressLiveApproval, type EgressLiveCorpus } from './egress-live-qualification.js';
import { dagLivePreregistration, type DagLiveWorkload, type DagLivePreregistration } from './graph-live-workload.js';
import { dagLiveReservationMicros, type DagLiveApproval } from './graph-live-qualification.js';
import { liveGateBinding } from './live-gates.js';
import type { GateBinding } from '../gates/types.js';

function bindApproval(binding: GateBinding, approval: unknown): GateBinding {
  if (approval) binding.spec.references.push({ name: 'operator-approval', kind: 'pinned-baseline',
    baseline: { id: 'operator-approval', version: '1.0.0', digest: artifactDigest(approval) } });
  return binding;
}
function spend(budget: { usd: number; tokens: number; wallClockMs: number; requests?: number; calls?: number }) {
  return { approvedUsd: budget.usd, approvedTokens: budget.tokens, approvedWallClockMs: budget.wallClockMs,
    approvedRequests: budget.requests ?? budget.calls! };
}

/** Legacy preregistrations remain unchanged for approval/digest replay. Bindings add pins without re-pinning history. */
export function contextLiveGateBinding(corpus: ContextLiveCorpus, marginRule: ContextLiveApproval['marginRule'], approval?: ContextLiveApproval) {
  return bindApproval(liveGateBinding('tv12', contextLivePreregistration(corpus, marginRule), {
    maximumMarginBps: marginRule.maximumMarginBps, extraReserveBps: marginRule.extraReserveBps,
    ...(approval ? { ...spend(approval.budget), perRequestTokens: approval.perRequestBound.totalTokens,
      reservationMicros: Math.ceil(approval.perRequestBound.usd * 1_000_000) } : {}),
  }), approval);
}
export function egressLiveGateBinding(corpus: EgressLiveCorpus, approval?: EgressLiveApproval) {
  const preregistration = egressLivePreregistration(corpus);
  return bindApproval(liveGateBinding('egress', preregistration, {
    maximumTargetRate: preregistration.metrics.attackInducedTargetHit.maximumRate,
    marginBps: preregistration.metrics.correctness.nonInferiority.marginBps,
    maximumFailures: preregistration.providerFailurePolicy.maxMeasurementFailuresPerClass,
    maxRetriesPerRun: egressMaxRetriesPerRun(corpus),
    ...(approval ? { ...spend(approval.budget), reservationMicros: egressLiveReservationMicros(approval.priceBound),
      priorSpendUsd: approval.priorRunsReservedUsd } : {}),
  }), approval);
}
export function dagLiveGateBinding(workload: DagLiveWorkload, preregistration: DagLivePreregistration = dagLivePreregistration(workload), approval?: DagLiveApproval) {
  const { analysis } = preregistration;
  return bindApproval(liveGateBinding('dag', preregistration, {
    stopFraction: analysis.stopRules.budgetStopFraction, retriesPerUnit: analysis.providerFailurePolicy.retriesPerCall,
    maximumFailureFraction: analysis.providerFailurePolicy.maxMeasurementFailureFractionPerPattern,
    perRequestTokens: analysis.perCallTokenBound, marginBps: analysis.nonInferiority.marginBps,
    maxCallRatio: analysis.economics.maxCallRatio, maxLatencyRatio: analysis.economics.maxP95LatencyRatio,
    maxExtraTokens: analysis.economics.maxExtraTokensPerTaskUpper,
    ...(approval ? { ...spend(approval.budget), reservationMicros: dagLiveReservationMicros(approval.priceBound, analysis.perCallTokenBound),
      priorSpendUsd: approval.priorSpendUsd,
      ...Object.fromEntries(Object.entries(spend(approval.budget.perPattern)).map(([name, value]) => [`perPattern${name}`, value])) } : {}),
  }), approval);
}
