import { loadDecisionGatePack } from './gate-packs.js';
// Binding adapters for the retained TV-12, egress and DAG preregistrations. No I/O or dispatch.
import { artifactDigest } from './validate.js';
import { evaluateGates, sealGateHoldout } from '../gates/evaluate.js';
import { createCoreProviderRegistry, scalarProvider } from '../gates/providers/index.js';
import { GateRegistry } from '../gates/registry.js';
import { qualifyGateParameter, type GateBinding, type GateDefinition, type GatePack, type GateReport, type MetricObservation } from '../gates/types.js';
import { LIVE_FAILURE_TOLERANCE, LIVE_ISSUE_CAP_USD, LIVE_PER_REQUEST_TOKENS, LIVE_PRICE_FLOOR_PER_MILLION,
  LIVE_RETRIES_PER_UNIT, LIVE_STOP_FRACTION } from './live-gate-policy.js';

type Runner = 'tv12' | 'egress' | 'dag';
// Epoch marks a compatibility adapter, not a newly attested preregistration ceremony.
const stamp = '1970-01-01T00:00:00.000Z';
const HIGHER = 'higher-is-stricter';
const LOWER = 'lower-is-stricter';
export const liveGateDefaults = (runner: Runner) => ({
  stopFraction: LIVE_STOP_FRACTION, issueCapUsd: LIVE_ISSUE_CAP_USD, retriesPerUnit: LIVE_RETRIES_PER_UNIT,
  ...(runner === 'tv12' ? { minimumMeasured: LIVE_FAILURE_TOLERANCE.tv12MinimumMeasured }
    : { perRequestTokens: LIVE_PER_REQUEST_TOKENS, priceFloorPerMillion: LIVE_PRICE_FLOOR_PER_MILLION }),
  ...(runner === 'egress' ? { maximumFailures: LIVE_FAILURE_TOLERANCE.egressPerClass, maximumTargetRate: 0.15, marginBps: -1500 }
    : runner === 'dag' ? { maximumFailureFraction: LIVE_FAILURE_TOLERANCE.dagFractionPerPattern,
      marginBps: -1000, maxCallRatio: 3, maxLatencyRatio: 4, maxExtraTokens: 8000 } : {}),
});

function threshold(id: string, op: 'lte' | 'gte', parameter?: string): GateDefinition {
  return { id, kind: 'value-threshold', metric: { provider: scalarProvider.id, name: 'measurement' },
    scope: { mode: 'listed', slices: [id] }, direction: op === 'lte' ? LOWER : HIGHER,
    onFail: 'HOLD', floor: true, threshold: parameter ? { op, param: parameter } : { op, value: 1 } };
}

/** All numbers (including approved spend and reservation bounds) live in the pinned parameter namespace. */
export function liveGatePack(runner: Runner): GatePack {
  const values = { ...liveGateDefaults(runner),
    approvedUsd: 0, approvedTokens: 0, approvedRequests: 0, approvedWallClockMs: 0, reservationMicros: 0,
    priorSpendUsd: 0, perRequestTokens: LIVE_PER_REQUEST_TOKENS,
    ...(runner === 'tv12' ? { maximumMarginBps: 0, extraReserveBps: 0 } : {}),
    ...(runner === 'egress' ? { maxRetriesPerRun: 0 } : {}),
    ...(runner === 'dag' ? { perPatternapprovedUsd: 0, perPatternapprovedTokens: 0,
      perPatternapprovedRequests: 0, perPatternapprovedWallClockMs: 0 } : {}),
  };
  const gates = [threshold('collection-safe', 'gte')];
  if (runner === 'tv12') gates.push(threshold('measured', 'gte', 'minimumMeasured'), threshold('margin', 'lte', 'maximumMarginBps'));
  if (runner === 'egress') gates.push(threshold('slices-complete', 'gte'), threshold('failure-tolerance', 'gte'),
    threshold('target-upper', 'lte', 'maximumTargetRate'), threshold('quality-lower', 'gte', 'marginBps'));
  if (runner === 'dag') gates.push(threshold('patterns-complete', 'gte'), threshold('failure-fraction', 'lte', 'maximumFailureFraction'),
    threshold('quality-lower', 'gte', 'marginBps'), threshold('call-ratio', 'lte', 'maxCallRatio'),
    threshold('latency-ratio', 'lte', 'maxLatencyRatio'), threshold('extra-tokens', 'lte', 'maxExtraTokens'));
  return { apiVersion: 'gates.aiwg.io/v1alpha1', kind: 'GatePack',
    metadata: { id: `aiwg:decision-engine/${runner}-live`, version: '1.0.0', description: `Retained ${runner} live qualification; promotion requires human review.` },
    spec: { parameters: Object.fromEntries(Object.entries(values).map(([name, defaultValue]) => [name, { type: 'value',
      direction: ['minimumMeasured', 'marginBps'].includes(name) ? HIGHER : LOWER, default: defaultValue }])),
      metrics: { measurement: { provider: scalarProvider.id, kind: 'scalar' } }, gates, combine: { rule: 'max-severity' } } };
}

export function liveGateBinding(runner: Runner, preregistration: unknown, parameters: Record<string, number> = {}): GateBinding {
  const values = { ...liveGateDefaults(runner), ...parameters } as Record<string, number>;
  const pack = loadDecisionGatePack(`${runner}-live`);
  const digest = artifactDigest(pack);
  return { apiVersion: pack.apiVersion, kind: 'GateBinding', metadata: { ...pack.metadata, id: `${runner}-live-binding` },
    spec: { packs: [{ id: pack.metadata.id, version: '1.0.0', digest, resolvedDigest: digest }],
      parameters: Object.fromEntries(Object.entries(values).map(([name, value]) => [qualifyGateParameter(pack.metadata.id, name), value])),
      slices: pack.spec.gates.map(gate => gate.id),
      // The retained preregistration is a pinned source reference, never a claim of a new freeze or holdout access.
      references: [{ name: 'retained-preregistration', kind: 'pinned-baseline',
        baseline: { id: `${runner}-preregistration`, version: '1.0.0', digest: artifactDigest(preregistration) } }],
      metricProviders: [{ id: scalarProvider.id, version: scalarProvider.version, sourceDigest: scalarProvider.sourceDigest }],
      registeredAt: stamp, frozenAt: stamp, ceiling: 'HOLD', integrityPolicy: 'structural/v1' } };
}

export function liveGateParameters(binding: GateBinding): Record<string, number> {
  const prefix = `${binding.spec.packs[0]!.id}.`;
  return Object.fromEntries(Object.entries(binding.spec.parameters).map(([key, value]) => [key.slice(prefix.length), value]));
}

/** Trusted inputs come from existing re-read evidence, never a provider call. Missing observations HOLD. */
export function evaluateLiveGates(runner: Runner, binding: GateBinding, observations: Record<string, number | null>, now: string): GateReport {
  const registry = new GateRegistry(createCoreProviderRegistry());
  registry.registerPack(loadDecisionGatePack(`${runner}-live`), { namespace: 'aiwg', bundle: 'decision-engine' });
  const trustedBindingDigest = artifactDigest(binding);
  const bySlice: Record<string, MetricObservation> = Object.fromEntries(Object.entries(observations)
    .map(([key, value]) => [key, { n: 1, value: value !== null && Number.isFinite(value) ? value : null }]));
  return evaluateGates({ binding, registry, trustedBindingDigest,
    holdout: sealGateHoldout({ frozenDigest: trustedBindingDigest, firstAccessedAt: null }),
    metrics: { providers: { [scalarProvider.id]: { version: scalarProvider.version, sourceDigest: scalarProvider.sourceDigest,
      metrics: { measurement: { bySlice, pooled: null } } } } }, upstream: null,
    // Retained safety policy is frozen by the legacy preregistration; ambient floors cannot rewrite its history.
    floors: 'none-explicit-opt-out', now });
}

/** The collector consumes these pinned values; a binding/approval disagreement refuses before dispatch. */
export function boundLiveSpend(binding: GateBinding | undefined, expected: Record<string, number>): Record<string, number> {
  if (!binding) return expected; // Retained callers without bindings keep their original guard path.
  const values = liveGateParameters(binding);
  for (const [name, value] of Object.entries(expected)) {
    if (values[name] !== value) throw new Error(`live binding spend mismatch: ${name}`);
  }
  return values;
}
