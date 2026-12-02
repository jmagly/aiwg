// Declarative qualification policy shared by the legacy projection and GatePack adapter.
import type { QualificationGateDefinition } from './types.js';

export const BLOCKING_FINDINGS: Readonly<Record<string, readonly string[]>> = {
  G1: ['p0-correctness-failed', 'execution-uncertain'],
  G2: ['privacy-denied'],
  G3: ['calibration-data-missing'],
  G6: ['p0-correctness-failed', 'execution-uncertain', 'privacy-denied', 'calibration-data-missing'],
};
export const DECISION_RELEASE_GATES: readonly QualificationGateDefinition[] = [
  { id: 'G0', title: 'contract and conformance', mandatory: true, requiredCaseIds: [], requiredEvidence: ['case-inventory-complete', 'contract-suite-complete'] },
  { id: 'G1', title: 'runtime and adapter correctness', mandatory: true, requiredCaseIds: [], requiredEvidence: ['runtime-suite-complete'] },
  { id: 'G2', title: 'privacy and security', mandatory: true, requiredCaseIds: [], requiredEvidence: ['privacy-scan-clean', 'security-suite-complete'] },
  { id: 'G3', title: 'calibration and held-out quality', mandatory: true, requiredCaseIds: [], requiredEvidence: ['immutable-splits', 'calibration-qualified'] },
  { id: 'G4', title: 'operational resilience', mandatory: true, requiredCaseIds: [], requiredEvidence: ['fault-suite-complete', 'drift-suite-complete'] },
  { id: 'G5', title: 'performance and resource bounds', mandatory: true, requiredCaseIds: [], requiredEvidence: ['load-manifest-qualified'] },
  { id: 'G6', title: 'release evidence and review', mandatory: true, requiredCaseIds: [], requiredEvidence: ['evidence-hashes-verified', 'review-decision-recorded'] },
];

import { expectedQualificationCaseIds } from './manifest.js';
import { qualificationEvidenceGate } from './gate-pack.js';
import type { GateDefinition } from '../../gates/types.js';

export function qualificationRequiredInputs(definition: QualificationGateDefinition): string[] {
  return [...new Set([
    ...(definition.id === 'G0' ? expectedQualificationCaseIds() : definition.requiredCaseIds).map(id => `case:${id}`),
    ...definition.requiredEvidence.map(id => `evidence:${id}`),
    ...(definition.id === 'G0' ? ['inventory-valid', 'evidence-unique'] : []),
  ])].map(id => `${definition.id}:${id}`);
}
export function qualificationGateDefinitions(definitions: readonly QualificationGateDefinition[]): GateDefinition[] {
  return definitions.filter(item => item.mandatory).flatMap(definition => {
    const required = qualificationRequiredInputs(definition);
    return [...(required.length ? [qualificationEvidenceGate(definition.id.toLowerCase(), required)] : []), {
      id: `${definition.id.toLowerCase()}-blocking-findings`, kind: 'predicate' as const, scope: { mode: 'all' as const },
      direction: 'higher-is-stricter' as const, onFail: 'HOLD' as const, floor: true,
      predicate: { op: 'eq' as const, left: { source: 'input' as const,
        pointer: `/metrics/providers/test.scalar~1v1/metrics/measurement/bySlice/${definition.id}/value` }, right: 0 },
    }];
  });
}
export const RELEASE_RECORD_CHECKS = ['within-budgets', 'benchmark-verified', 'snapshot-verified', 'metrics-recorded',
  'workspace-clean', 'reviewer-recorded', 'suites-verified', 'gates-passed', 'qualification-promoted'] as const;
export const releaseRecordGateDefinitions = (): GateDefinition[] => [
  ...RELEASE_RECORD_CHECKS.map(id => qualificationEvidenceGate(id, [id])), {
    id: 'integrity-ceiling', kind: 'upstream-ceiling', scope: { mode: 'all' },
    direction: 'higher-is-stricter', onFail: 'HOLD', floor: true,
  },
];
