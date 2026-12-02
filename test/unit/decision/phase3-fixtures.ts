import { syntheticCases, syntheticSplitPlan } from './qualification-gate-fixtures.js';
import { syntheticIntegrity, integrityVariants, integrityOutcomes } from './integrity-ceiling-fixtures.js';
import { GATE_ARTIFACT_SCHEMAS } from '../../../src/decision/qualification/gate-evidence.js';
import { evaluateBinaryHeldout } from '../../../src/decision/qualification/quality.js';
import type { QualificationRunManifest, QualificationReport } from '../../../src/decision/qualification/types.js';
import type { ExecutedQualification } from '../../../src/decision/qualification/runner.js';
import type { QualificationReleaseInputs } from '../../../src/decision/qualification/release.js';

export const proof = { artifactsVerified: true, loadArtifactVerified: true };
const cases = syntheticCases();
export const base: QualificationRunManifest = {
  schemaVersion: 'decision-qualification-run/v1', mode: 'offline', runId: 'phase3-golden',
  generatedAt: '2026-09-24T00:00:00.000Z', sourceCommit: 'a'.repeat(40), dirty: false, cases,
  evidence: cases.map(({ id, evidenceIds }) => ({ caseId: id, executable: true, outcome: 'pass',
    artifact: `${id}.json`, digest: `sha256:${'a'.repeat(64)}`, testEvidenceIds: [...(evidenceIds ?? [])] })),
  evidenceFlags: { 'privacy-scan-clean': true },
  gateArtifacts: Object.fromEntries(Object.entries(GATE_ARTIFACT_SCHEMAS).map(([name, schemaVersion]) =>
    [name, { artifact: `unit/${name}.json`, digest: `sha256:${'b'.repeat(64)}`, schemaVersion }])),
};
export function qualificationVariants(): Array<{ id: string; manifest: QualificationRunManifest }> {
  return [
    { id: 'complete', manifest: base }, { id: 'missing', manifest: { ...base, evidence: [], gateArtifacts: {} } },
    { id: 'dirty', manifest: { ...base, dirty: true } },
    { id: 'duplicate', manifest: { ...base, evidence: [...base.evidence, base.evidence[0]!] } },
    { id: 'invented', manifest: { ...base, evidence: [...base.evidence, { ...base.evidence[0]!, caseId: 'C99' }] } },
    ...['privacy-denied', 'p0-correctness-failed', 'execution-uncertain', 'calibration-data-missing'].map(flag =>
      ({ id: flag, manifest: { ...base, evidenceFlags: { ...base.evidenceFlags, [flag]: true } } })),
    ...cases.flatMap(item => ['fail', 'skip', 'missing-digest'].map(outcome => ({ id: `${item.id}-${outcome}`,
      manifest: { ...base, evidence: base.evidence.map(row => row.caseId !== item.id ? row : {
        ...row, ...(outcome === 'missing-digest' ? { digest: null } : { outcome: outcome as 'fail' | 'skip' }),
      }) } }))),
  ];
}

const pins = Object.fromEntries(['definition', 'ruleset', 'binding', 'adapter', 'requestedModel', 'servedModel', 'policy',
  'calibration', 'dataset', 'split', 'seed', 'priceCatalog', 'compilePrefixCache', 'receiptReplay', 'resultCache']
  .map((name, index) => [name, `sha256:${String(index + 1).padStart(64, '0')}`])) as QualificationReleaseInputs['pins'];
const plan = syntheticSplitPlan();
const metrics = { ...evaluateBinaryHeldout(plan.splits, plan.splits.find(split => split.name === 'test')!.ids.map((id, index) => ({
  id, slice: 'synthetic', label: (index % 2) as 0 | 1, probability: index % 2 ? 0.9 : 0.1, accepted: true,
  latencyMs: 10, inputTokens: 5, outputTokens: 1, costUsd: null, calls: 1, retries: 0, fallbacks: 0 }))),
  stability: null, injectionSensitivity: null };
export function releaseVariants(report: QualificationReport) {
  return integrityOutcomes.flatMap(upstream => integrityOutcomes.flatMap(reportDecision => integrityVariants.flatMap(variant =>
    [true, false].map(complete => ({
      id: `${upstream}-${reportDecision}-${variant.name}-${complete}`,
      executed: { manifest: base, report: { ...report, decision: reportDecision },
        verification: base.evidence.map(row => ({ caseId: row.caseId, verified: true })) } as ExecutedQualification,
      input: { commands: ['offline-golden'], environment: 'existing-synthetic-fixture', pins,
        budgets: { calls: 10 }, actuals: { calls: 0 }, reviewer: complete ? 'fixture-reviewer' : null,
        integrity: syntheticIntegrity({ ...variant.patch, release_gate: { decision: upstream, reasons: [] } }),
        benchmark: { planDigest: `sha256:${'1'.repeat(64)}`, trustedPlanDigest: `sha256:${'1'.repeat(64)}`,
          decision: 'pass', sampleN: 10, minimumN: 10 }, metrics,
        integritySnapshot: { digest: `sha256:${'9'.repeat(64)}`, artifactCount: 3 } } as QualificationReleaseInputs,
    })))));
}
