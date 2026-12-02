import type {
  QualificationGateDefinition,
  QualificationGateResult,
  QualificationReport,
  QualificationRunManifest,
} from './types.js';
import { expectedQualificationCaseIds, validateCaseInventory } from './manifest.js';
import { deriveGateEvidence, DERIVED_GATE_EVIDENCE, type QualificationEvidenceProof } from './gate-evidence.js';

import { BLOCKING_FINDINGS, DECISION_RELEASE_GATES, qualificationGateDefinitions, qualificationRequiredInputs } from './gate-policy.js';
import { evaluateQualificationPack, qualificationEvidenceGate } from './gate-pack.js';
export { DECISION_RELEASE_GATES } from './gate-policy.js';

function qualificationGateObservations(
  definition: QualificationGateDefinition,
  manifest: QualificationRunManifest,
  derived: Readonly<Record<string, boolean>>,
): { result: QualificationGateResult; attestations: { id: string; passed: boolean }[]; required: string[]; blockers: number } {
  const evidenceByCase = new Map(manifest.evidence.map(item => [item.caseId, item]));
  const requiredCases = definition.id === 'G0'
    ? expectedQualificationCaseIds()
    : definition.requiredCaseIds;
  const missing: string[] = [];
  const failed: string[] = [];
  if (definition.id === 'G0') {
    missing.push(...validateCaseInventory(manifest.cases).map(error => `inventory:${error}`));
    const seen = new Set<string>();
    const known = new Set(expectedQualificationCaseIds());
    for (const item of manifest.evidence) {
      if (seen.has(item.caseId)) failed.push(`duplicate-evidence:${item.caseId}`);
      if (!known.has(item.caseId)) failed.push(`unknown-evidence:${item.caseId}`);
      seen.add(item.caseId);
    }
  }

  for (const caseId of requiredCases) {
    const evidence = evidenceByCase.get(caseId);
    if (!evidence || !evidence.executable || !evidence.artifact || !evidence.digest
      || !/^sha256:[a-f0-9]{64}$/.test(evidence.digest)) {
      missing.push(`case:${caseId}`);
    } else if (evidence.outcome !== 'pass') {
      failed.push(`case:${caseId}:${evidence.outcome}`);
    }
  }
  // Derived names are recomputed from recorded evidence; a caller-set flag of
  // the same name is ignored rather than trusted.
  const derivedNames = new Set(DERIVED_GATE_EVIDENCE);
  for (const key of definition.requiredEvidence) {
    const value = derivedNames.has(key) ? derived[key] : manifest.evidenceFlags[key];
    if (value !== true) missing.push(`evidence:${key}`);
  }
  for (const key of BLOCKING_FINDINGS[definition.id] ?? []) {
    if (manifest.evidenceFlags[key] === true) failed.push(`finding:${key}`);
  }

  // Mandatory gates never turn absent evidence into a skip/pass. Skip is reserved
  // for future explicitly optional gates.
  const status = missing.length || failed.length ? (definition.mandatory ? 'fail' : 'skip') : 'pass';
  // One attestation per required input; no suite-complete flag can waive a blocking finding.
  const required = qualificationRequiredInputs(definition).map(id => id.slice(definition.id.length + 1));
  const attestations = required.map(id => ({ id: `${definition.id}:${id}`, passed:
    id === 'inventory-valid' ? !missing.some(item => item.startsWith('inventory:'))
      : id === 'evidence-unique' ? !failed.some(item => /^(duplicate|unknown)-evidence:/.test(item))
        : !missing.includes(id) && !failed.some(item => item.startsWith(`${id}:`)) }));
  return { result: { id: definition.id, title: definition.title, status, missing: missing.sort(), failed: failed.sort() },
    attestations, required: attestations.map(item => item.id), blockers: failed.filter(item => item.startsWith('finding:')).length };

}

/**
 * Structural evaluator. Suite, inventory and artifact-backed flags are derived
 * from the manifest; `evidence-hashes-verified` is only true when the
 * executable pipeline passes a proof after re-reading every artifact.
 */
export function evaluateQualification(
  manifest: QualificationRunManifest,
  definitions: readonly QualificationGateDefinition[] = DECISION_RELEASE_GATES,
  proof: QualificationEvidenceProof = {},
): QualificationReport {
  const derived = deriveGateEvidence(manifest, proof);
  const observations = definitions.map(definition => qualificationGateObservations(definition, manifest, derived));
  const active = observations.filter((_, index) => definitions[index]?.mandatory);
  const checks = qualificationGateDefinitions(definitions);
  const { binding, gateReport } = evaluateQualificationPack({ id: definitions === DECISION_RELEASE_GATES ? 'aiwg:decision-engine/release-qualification' : 'project:qualification-custom',
    gates: checks.length ? checks : [qualificationEvidenceGate('optional-only', ['optional-only'])],
    attestations: active.length ? active.flatMap(item => item.attestations) : [{ id: 'optional-only', passed: true }],
    scalars: active.map(({ result, blockers }) => ({ slice: result.id, value: blockers })), now: manifest.generatedAt });
  const gates = observations.map(({ result }, index) => ({ ...result, status: definitions[index]?.mandatory
    ? gateReport.gateEvidence.some(item => (item.gateId === result.id.toLowerCase() || item.gateId === `${result.id.toLowerCase()}-blocking-findings`) && item.status !== 'pass')
      ? 'fail' as const : 'pass' as const
    : result.status }));
  return {
    schemaVersion: 'decision-qualification-report/v1',
    runId: manifest.runId,
    generatedAt: manifest.generatedAt,
    decision: gateReport.decision,
    gateBinding: binding, gateReport,
    gates,
  };
}
