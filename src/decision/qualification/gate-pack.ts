import { loadDecisionGatePack } from '../gate-packs.js';
import { artifactDigest } from '../validate.js';
import { evaluateGates, sealGateHoldout, sealUpstream } from '../../gates/evaluate.js';
import { createCoreProviderRegistry, evidenceProvider, scalarProvider } from '../../gates/providers/index.js';
import { GateRegistry } from '../../gates/registry.js';
import type { GateBinding, GateDefinition, GatePack, GateReport } from '../../gates/types.js';
import type { QualificationIntegrityMetadata } from '../../gates/upstream-ceiling.js';

// Compatibility marker; historical release inputs did not require a clock.
const stamp = '1970-01-01T00:00:00.000Z';
export const qualificationEvidenceGate = (id: string, required: string[]): GateDefinition => ({
  id, kind: 'evidence', metric: { provider: evidenceProvider.id, name: 'attestations' },
  evidence: { required }, scope: { mode: 'all' }, direction: 'higher-is-stricter', onFail: 'HOLD', floor: true,
});

/** Historical policies are explicit, pinned packs, independent of ambient project configuration. */
export function evaluateQualificationPack(options: {
  id: string; gates: GateDefinition[]; attestations: { id: string; passed: boolean }[];
  scalars?: { slice: string; value: number }[];
  now: string; integrity?: QualificationIntegrityMetadata; ceiling?: GateBinding['spec']['ceiling'];
}): { binding: GateBinding; gateReport: GateReport } {
  const pack = options.id.startsWith('aiwg:') ? loadDecisionGatePack(options.id.split('/')[1]!)
    : qualificationGatePack(options.id, options.gates);
  const registry = new GateRegistry(createCoreProviderRegistry());
  registry.registerPack(pack, { namespace: options.id.startsWith('aiwg:') ? 'aiwg' : 'project', bundle: 'decision-engine' });
  const resolved = registry.resolvePack(options.id);
  const binding: GateBinding = {
    apiVersion: pack.apiVersion, kind: 'GateBinding', metadata: { ...pack.metadata, id: `${options.id}-binding` },
    spec: { packs: [{ id: options.id, version: '1.0.0', digest: resolved.digest, resolvedDigest: resolved.resolvedDigest }],
      parameters: {}, slices: ['qualification'], references: [],
      metricProviders: [evidenceProvider, scalarProvider].map(({ id, version, sourceDigest }) => ({ id, version, sourceDigest })),
      registeredAt: stamp, frozenAt: stamp, ceiling: options.ceiling ?? 'PROMOTE',
      integrityPolicy: options.integrity ? 'qualification-release/v1' : 'structural/v1' },
  };
  const trustedBindingDigest = artifactDigest(binding);
  return { binding, gateReport: evaluateGates({ binding, registry, trustedBindingDigest,
    holdout: sealGateHoldout({ frozenDigest: trustedBindingDigest, firstAccessedAt: null }),
    metrics: { providers: { [evidenceProvider.id]: evidenceProvider.compute(options.attestations),
      [scalarProvider.id]: scalarProvider.compute(options.scalars ?? []) } },
    upstream: options.integrity ? sealUpstream(options.integrity) : null,
    // Retained G0-G6/release policy must not silently adopt new project floors.
    floors: 'none-explicit-opt-out', now: Number.isFinite(Date.parse(options.now)) ? new Date(options.now).toISOString() : stamp }) };
}

export function qualificationGatePack(id: string, gates: GateDefinition[]): GatePack {
  return {
    apiVersion: 'gates.aiwg.io/v1alpha1', kind: 'GatePack',
    metadata: { id: id, version: '1.0.0', description: 'Retained qualification release policy.' },
    spec: { metrics: { attestations: { provider: evidenceProvider.id, kind: 'evidence' },
      measurement: { provider: scalarProvider.id, kind: 'scalar' } },
      gates: gates, combine: { rule: 'max-severity' } },
  };
}
