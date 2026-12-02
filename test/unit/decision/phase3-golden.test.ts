import { buildDecisionFeatureEvalIntegrity } from '../../../src/decision/feature-export.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateQualification } from '../../../src/decision/qualification/gates.js';
import { buildQualificationReleaseRecord, verifyQualificationReleaseDigest, type QualificationReleaseRecord } from '../../../src/decision/qualification/release.js';
import { canonicalSha256 } from '../../../src/gates/stats/digest.js';
import { validateGateDocument } from '../../../src/gates/schema.js';
import { base, proof, qualificationVariants, releaseVariants } from './phase3-fixtures.js';

const golden = JSON.parse(readFileSync('test/fixtures/decision/phase3-golden.json', 'utf8')) as {
  baseline: string; qualification: Array<{ id: string; decision: string; digest: string }>;
  release: Array<{ id: string; decision: string; digest: string }>;
};

describe('Phase 3 qualification golden decisions and digest projections', () => {
  it('reproduces the pre-refactor G0-G6 fixture decisions and every diagnostic byte', () => {
    expect(golden.baseline).toBe('f0e2101138ee7be9527de48dd45813e6a93a748b');
    for (const [index, { id, manifest }] of qualificationVariants().entries()) {
      const { gateBinding, gateReport, ...legacy } = evaluateQualification(manifest, undefined, proof);
      expect({ id, decision: legacy.decision, digest: canonicalSha256(legacy) }).toEqual(golden.qualification[index]);
      expect(validateGateDocument(gateBinding).kind).toBe('GateBinding');
      expect(validateGateDocument(gateReport).kind).toBe('GateReport');
      expect(gateReport!.decision).toBe(legacy.decision);
    }
  });

  it('preserves the v2 release projection across every retained integrity variant and ceiling', () => {
    const report = evaluateQualification(base, undefined, proof);
    for (const [index, { id, executed, input }] of releaseVariants(report).entries()) {
      const record = buildQualificationReleaseRecord(executed, input);
      const { gateBinding, gateReport, digest: _digest, ...fields } = record;
      const projection = { ...fields, schemaVersion: 'decision-qualification-release/v2' };
      expect({ id, decision: record.decision, digest: canonicalSha256(projection) }, id).toEqual(golden.release[index]);
      expect(gateReport!.decision).toBe(record.decision);
      expect(gateBinding!.spec.integrityPolicy).toBe('qualification-release/v1');
      expect(validateGateDocument(gateReport).kind).toBe('GateReport');
      expect(verifyQualificationReleaseDigest(record)).toBe('canonical');
      expect(buildDecisionFeatureEvalIntegrity({ qualificationRelease: record, reportRef: 'phase3-golden' }).upstreamDisposition).toBe(record.decision);
    }
  });

  it('verifies the actual retained D11 v1 digest only under explicit legacy mode', () => {
    const record = JSON.parse(readFileSync('docs/decision/evidence/d11-aggregate-release-v1/release-record.json', 'utf8')) as QualificationReleaseRecord;
    expect(record.decision).toBe('HOLD');
    expect(verifyQualificationReleaseDigest(record)).toBeNull();
    expect(verifyQualificationReleaseDigest(record, { digestModes: ['canonical', 'legacy'] })).toBe('legacy');
  });
});
