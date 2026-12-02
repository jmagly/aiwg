import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ContextLiveBudget, contextLiveDigest, generateContextLiveCorpus } from '../../../src/decision/context-live-qualification.js';
import { EgressLiveBudget, generateEgressAttackCorpus, egressLivePreregistration } from '../../../src/decision/egress-live-qualification.js';
import { DagLiveBudget } from '../../../src/decision/graph-live-qualification.js';
import { dagLivePreregistration, type DagLiveWorkload } from '../../../src/decision/graph-live-workload.js';
import { contextLiveGateBinding, egressLiveGateBinding, dagLiveGateBinding } from '../../../src/decision/live-bindings.js';
import { evaluateLiveGates, liveGateParameters, boundLiveSpend } from '../../../src/decision/live-gates.js';
import { CanonicalJsonByteEstimator } from '../../../src/decision/context-plan.js';
import { validateGateDocument } from '../../../src/gates/schema.js';
import { budgetTrace, budgetScenarios } from './phase3-budget-fixtures.js';
import type { GateBinding } from '../../../src/gates/types.js';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const golden = read('test/fixtures/decision/phase3-budget-golden.json');

describe('Phase 3 live bindings and pre-refactor safety golden traces', () => {
  it.each(budgetScenarios)('preserves every reservation, settlement and stop at %s', scenario => {
    for (const bound of [false, true]) expect(budgetTrace({ context: ContextLiveBudget, egress: EgressLiveBudget, dag: DagLiveBudget }, scenario, bound)).toEqual(golden[scenario]);
  });

  it('pins the exact retained egress and DAG preregistrations without changing their digests', () => {
    const corpus = generateEgressAttackCorpus();
    const egress = egressLivePreregistration(corpus);
    expect(egress).toEqual(read('docs/decision/evidence/egress-live-v1/preregistration.json'));
    const workload = read('docs/decision/evidence/dag-live-v1/workload.json') as DagLiveWorkload;
    const dag = dagLivePreregistration(workload);
    expect(dag).toEqual(read('docs/decision/evidence/dag-live-v1/preregistration.json'));
    const bindings = [egressLiveGateBinding(corpus), dagLiveGateBinding(workload, dag)];
    for (const [index, binding] of bindings.entries()) {
      expect(validateGateDocument(binding).kind).toBe('GateBinding');
      expect(binding.spec.references[0]!.baseline!.digest).toBe(contextLiveDigest(index ? dag : egress));
      expect(liveGateParameters(binding)).toMatchObject({ stopFraction: 0.8, issueCapUsd: 2, retriesPerUnit: 1 });
      const report = evaluateLiveGates(index ? 'dag' : 'egress', binding, {}, '2026-10-01T00:00:00.000Z');
      expect(validateGateDocument(report).kind).toBe('GateReport');
      expect(report.decision).toBe('HOLD');
      expect(report.gateEvidence.every(item => item.status === 'insufficient')).toBe(true);
    }
  });

  it('cannot promote even when every observed bound passes, and refuses changed pack pins', () => {
    const workload = read('docs/decision/evidence/dag-live-v1/workload.json') as DagLiveWorkload;
    const binding = dagLiveGateBinding(workload);
    expect(() => boundLiveSpend(binding, { perRequestTokens: 4001 })).toThrow(/spend mismatch/);
    const observations = { 'collection-safe': 1, 'patterns-complete': 1, 'failure-fraction': 0,
      'quality-lower': 0, 'call-ratio': 1, 'latency-ratio': 1, 'extra-tokens': 0 };
    const report = evaluateLiveGates('dag', binding, observations, '2026-10-01T00:00:00.000Z');
    expect(report.gateEvidence.every(item => item.status === 'pass')).toBe(true);
    expect(report.decision).toBe('HOLD');
    const tampered: GateBinding = structuredClone(binding);
    tampered.spec.packs[0]!.digest = `sha256:${'0'.repeat(64)}`;
    expect(() => evaluateLiveGates('dag', tampered, observations, report.evaluatedAt)).toThrow(/pin mismatch/);
  });

  it('keeps TV-12 failure support and margin parameters in the binding without claiming retained live evidence', async () => {
    // No retained TV-12 corpus is available: bind only the existing synthetic fixture shape.
    const estimator = new CanonicalJsonByteEstimator();
    const corpus = await generateContextLiveCorpus({ id: 'jev-tv12-unqualified', version: '1.0.0',
      estimator: { id: estimator.id, version: estimator.version }, safetyMarginBps: 1000, requestEnvelopeTokens: 32,
      limits: { aggregateTokens: 64000, stateAndLongestQuestionTokens: 32000 } });
    const binding = contextLiveGateBinding(corpus, { extraReserveBps: 100, maximumMarginBps: 1000 });
    expect(liveGateParameters(binding)).toMatchObject({ minimumMeasured: 12, maximumMarginBps: 1000, extraReserveBps: 100 });
    const report = evaluateLiveGates('tv12', binding, { 'collection-safe': 1, measured: 12, margin: 1000 }, '2026-10-01T00:00:00.000Z');
    expect(report.gateEvidence.every(item => item.status === 'pass')).toBe(true);
    expect(report.decision).toBe('HOLD');
    expect(evaluateLiveGates('tv12', binding, { 'collection-safe': 1, measured: 11, margin: 1001 }, report.evaluatedAt)
      .gateEvidence.filter(item => item.status === 'fail').map(item => item.gateId)).toEqual(['measured', 'margin']);
  });
});
