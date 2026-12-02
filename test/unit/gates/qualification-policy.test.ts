import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadDecisionGatePack } from '../../../src/decision/gate-packs.js';
import { qualificationGatePack, qualificationEvidenceGate } from '../../../src/decision/qualification/gate-pack.js';
import { qualificationGateDefinitions, DECISION_RELEASE_GATES, releaseRecordGateDefinitions } from '../../../src/decision/qualification/gate-policy.js';
import { liveGatePack } from '../../../src/decision/live-gates.js';
import { evaluateGates, sealGateHoldout, sealUpstream, type EvaluateGatesInput } from '../../../src/gates/evaluate.js';
import { validateGateReport } from '../../../src/gates/report.js';
import { GateRegistry } from '../../../src/gates/registry.js';
import { createCoreProviderRegistry, evidenceProvider } from '../../../src/gates/providers/index.js';
import { artifactDigest } from '../../../src/decision/validate.js';
import { syntheticIntegrity } from '../decision/integrity-ceiling-fixtures.js';
import type { GateBinding } from '../../../src/gates/types.js';

function context(policy?: GateBinding['spec']['integrityPolicy']): EvaluateGatesInput {
  const registry = new GateRegistry(createCoreProviderRegistry());
  const pack = qualificationGatePack('project:qualification-test', [qualificationEvidenceGate('required', ['required']), {
    id: 'integrity-ceiling', kind: 'upstream-ceiling', scope: { mode: 'all' },
    direction: 'higher-is-stricter', onFail: 'HOLD', floor: true,
  }]);
  registry.registerPack(pack, { namespace: 'project' });
  const resolved = registry.resolvePack(pack.metadata.id);
  const binding: GateBinding = { apiVersion: pack.apiVersion, kind: 'GateBinding', metadata: pack.metadata,
    spec: { packs: [{ id: pack.metadata.id, version: '1.0.0', digest: resolved.digest, resolvedDigest: resolved.resolvedDigest }],
      parameters: {}, slices: ['all'], references: [],
      metricProviders: [{ id: evidenceProvider.id, version: evidenceProvider.version, sourceDigest: evidenceProvider.sourceDigest }],
      registeredAt: '2026-09-01T00:00:00.000Z', frozenAt: '2026-09-01T00:00:00.000Z',
      ...(policy ? { integrityPolicy: policy } : {}) } };
  const trustedBindingDigest = artifactDigest(binding);
  return { binding, registry, trustedBindingDigest,
    holdout: sealGateHoldout({ frozenDigest: trustedBindingDigest, firstAccessedAt: null }),
    metrics: { providers: { [evidenceProvider.id]: evidenceProvider.compute([{ id: 'required', passed: true }]) } },
    upstream: sealUpstream(syntheticIntegrity({ integrity_mode: 'isolated' })),
    floors: 'none-explicit-opt-out', now: '2026-10-01T00:00:00.000Z' };
}

describe('qualification packs and pinned compatibility policies', () => {
  it('registers exactly the authored files, and keeps the shipped packs equal to the adapters', () => {
    const root = 'agentic/code/addons/decision-engine';
    const manifest = JSON.parse(readFileSync(`${root}/manifest.json`, 'utf8'));
    expect(readdirSync(`${root}/gate-packs`).sort()).toEqual(manifest.gatePacks.map((name: string) =>
      `${name}.gatepack.${['absolute-screening', 'integrity-ceiling'].includes(name) ? 'yaml' : 'json'}`).sort());
    expect(loadDecisionGatePack('release-qualification')).toEqual(qualificationGatePack(
      'aiwg:decision-engine/release-qualification', qualificationGateDefinitions(DECISION_RELEASE_GATES)));
    expect(loadDecisionGatePack('release-record')).toEqual(qualificationGatePack(
      'aiwg:decision-engine/release-record', releaseRecordGateDefinitions()));
    for (const runner of ['tv12', 'egress', 'dag'] as const) expect(loadDecisionGatePack(`${runner}-live`)).toEqual(liveGatePack(runner));
  });

  it('retains historical release integrity only with the explicit pinned policy', () => {
    expect(evaluateGates(context()).decision).toBe('HOLD');
    const legacy = context('qualification-release/v1');
    const report = evaluateGates(legacy);
    expect(report.decision).toBe('PROMOTE');
    expect(validateGateReport(report, legacy).valid).toBe(true);
    expect(() => evaluateGates({ ...legacy, floors: {} })).toThrow(/require explicit project floors opt-out/);
    const tampered = context();
    tampered.binding.spec.integrityPolicy = 'qualification-release/v1';
    expect(() => evaluateGates(tampered)).toThrow(/binding digest/);
    expect(() => evaluateGates(context('structural/v1'))).toThrow(/refuses upstream/);
    const unknown = context('qualification-release/v1');
    (unknown.binding.spec as { integrityPolicy: string }).integrityPolicy = 'unknown';
    expect(() => evaluateGates(unknown)).toThrow(/schema/);
  });

  it.each(['HOLD', 'ROLLBACK'] as const)('cannot upgrade upstream %s under a retained policy', decision => {
    const input = context('qualification-release/v1');
    input.upstream = sealUpstream(syntheticIntegrity({ release_gate: { decision, reasons: [] } }));
    const report = evaluateGates(input);
    expect(report.decision).toBe(decision);
    expect(report.gateEvidence.find(item => item.gateId === 'integrity-ceiling')).toMatchObject({ status: 'fail', outcome: decision });
    expect(validateGateReport(report, input).valid).toBe(true);
    const { digest: _digest, ...fields } = { ...report, decision: 'PROMOTE' as const };
    expect(validateGateReport({ ...fields, digest: artifactDigest(fields) }, input).valid).toBe(false);
  });
});
