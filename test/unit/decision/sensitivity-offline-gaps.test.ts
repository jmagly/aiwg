import { describe, expect, it, vi } from 'vitest';
import { readReplayArtifacts } from '../../../tools/decision/comparative-replay.js';
import { REPLAY_CLOCK } from '../../../tools/decision/comparative-replay-corpus.js';
import { artifactPin } from '../../../src/decision/validate.js';
import { analyzeDecisionSensitivity } from '../../../src/decision/sensitivity/runtime.js';
import { sensitivityDigest, validateSensitivityPlan, validateSensitivityReport } from '../../../src/decision/sensitivity/contract.js';
import type { SensitivityReevaluationRequest, SensitivityRuntimeRequest } from '../../../src/decision/sensitivity/types.js';

// Reuse the authored offline corpus without modifying its assets or generator.
const source = readReplayArtifacts().corpus.roots.find(root => root.slice === 'threshold-boundary')!.request;
const epoch = Date.parse(REPLAY_CLOCK);
function request(): SensitivityRuntimeRequest {
  const request = structuredClone(source) as SensitivityRuntimeRequest;
  const plan = request.plan;
  plan.analysisKind = 'input-reevaluation';
  plan.allowedPaths = ['/input/quantity'];
  plan.pathDomains = [{ path: '/input/quantity', values: [100, 200], sensitivity: 'restricted' }];
  plan.variants = [100, 200].map((value, index) => ({ id: `change-${index}`, changes: [{ path: '/input/quantity', value }] }));
  plan.budgets = { maxVariants: 2, maxBackendCalls: 10, maxTokens: 10000, maxCostMicros: 10000, concurrency: 1, deadlineMs: 10000 };
  plan.privacy.egress = 'no-external-egress';
  plan.baselineStability = { enabled: false, repeats: 0 };
  plan.probeControl.maxPerPrincipalSubjectPath = 10;
  plan.authorization.expiresAt = new Date(epoch + 5000).toISOString();
  request.now = () => epoch;
  request.probeState = { reportsByWindow: new Map(), pathCounts: new Map() };
  return request;
}
function result(request: SensitivityRuntimeRequest, invocation: SensitivityReevaluationRequest) {
  const result = structuredClone(request.sourceResult);
  result.metadata.id = invocation.invocationId;
  result.spec.invocationId = invocation.invocationId;
  for (const evaluation of Object.values(result.spec.evaluations)) {
    evaluation.spec.invocationId = invocation.invocationId;
    evaluation.spec.attempts = [{ ...evaluation.spec.attempts[0]!, usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.00001 } }];
  }
  return result;
}

describe('D23 offline acceptance gaps (#2616)', () => {
  it.each(['action', 'label'])('CFX-DOMAIN-01 rejects nested unauthorized %s values', key => {
    const run = request();
    const value = { nested: [{ [key]: 'PRIVATE-DOMAIN-CANARY' }] };
    run.plan.pathDomains[0]!.values = [value];
    run.plan.variants = [{ id: 'nested', changes: [{ path: '/input/quantity', value }] }];
    expect(() => validateSensitivityPlan(run.plan)).toThrow(/unauthorized/);
    try { validateSensitivityPlan(run.plan); } catch (error) {
      expect(JSON.stringify(error)).not.toContain('PRIVATE-DOMAIN-CANARY');
    }
  });
  it('CFX-PREFLIGHT-01 validates all input variants before baseline or variant inference', async () => {
    const run = request();
    run.plan.baselineStability = { enabled: true, repeats: 1 };
    run.plan.pathDomains[0]!.values.push('PRIVATE-TYPE-CANARY');
    run.plan.variants[1]!.changes[0]!.value = 'PRIVATE-TYPE-CANARY';
    const evaluate = vi.fn(async invocation => result(run, invocation));
    run.reevaluate = evaluate;
    const report = await analyzeDecisionSensitivity(run);
    expect(report.status).toBe('rejected');
    expect(report.rows).toEqual([]);
    expect(evaluate).not.toHaveBeenCalled();
    expect(run.probeState!.reportsByWindow!.size).toBe(0);
    expect(JSON.stringify(report)).not.toContain('PRIVATE-TYPE-CANARY');
    expect(report.actionAuthorization).toBe('not-authorized');
  });

  it('CFX-PREFLIGHT-02 rejects invalid alternate policy types before replay', async () => {
    const run = request();
    run.plan.analysisKind = 'policy-replay';
    run.plan.budgets.maxBackendCalls = 0;
    const path = '/binding/spec/evaluations/parcel/targets/0/acceptance/minimumBps';
    run.plan.allowedPaths = [path];
    run.plan.pathDomains = [{ path, values: ['PRIVATE-POLICY-CANARY'], sensitivity: 'restricted' }];
    run.plan.variants = [{ id: 'invalid-policy', changes: [{ path, value: 'PRIVATE-POLICY-CANARY' }] }];
    const report = await analyzeDecisionSensitivity(run);
    expect(report.status).toBe('rejected');
    expect(report.rows).toEqual([]);
    expect(report.budget.backendCalls).toBe(0);
    expect(JSON.stringify(report)).not.toContain('PRIVATE-POLICY-CANARY');
  });

  it.each([false, true])('CFX-AUTH-02 rechecks expiry before each dispatch with baseline=%s', async baseline => {
    const run = request();
    run.plan.baselineStability = { enabled: baseline, repeats: baseline ? 2 : 0 };
    let now = epoch;
    run.now = () => now;
    const evaluate = vi.fn(async invocation => {
      now = epoch + 6000; // Expired, but still inside the execution deadline.
      return result(run, invocation);
    });
    run.reevaluate = evaluate;
    const report = await analyzeDecisionSensitivity(run);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(report.status).toBe('partial');
    expect(report.rows).toHaveLength(1);
    expect(report.warnings).toContain('authorization expired before dispatch');
    expect(report.actionAuthorization).toBe('not-authorized');
  });

  it('CFX-PRIVACY-02 omits evaluator error text and returned invocation values from reports', async () => {
    for (const failure of ['throw', 'invocation']) {
      const run = request();
      run.reevaluate = async invocation => {
        if (failure === 'throw') throw new Error('PRIVATE-ERROR-CANARY prompt body password bearer secret');
        const returned = result(run, invocation);
        returned.spec.invocationId = 'PRIVATE-ERROR-CANARY';
        return returned;
      };
      const report = await analyzeDecisionSensitivity(run);
      expect(report.status).toBe('failed');
      expect(JSON.stringify(report)).not.toContain('PRIVATE-ERROR-CANARY');
      expect(report.actionAuthorization).toBe('not-authorized');
      expect(validateSensitivityReport(report)).toBe(report);
    }
  });

  it('CFX-PRIVACY-03 does not echo unauthorized action values in rejected reports', async () => {
    const run = request();
    const value = { action: 'PRIVATE-ACTION-CANARY' };
    run.plan.pathDomains[0]!.values = [value];
    run.plan.variants = [{ id: 'denied', changes: [{ path: '/input/quantity', value }] }];
    const report = await analyzeDecisionSensitivity(run);
    expect(report.status).toBe('rejected');
    expect(JSON.stringify(report)).not.toContain('PRIVATE-ACTION-CANARY');
  });

  it('CFX-SPEND-01 charges row spend for new invocations on the same model and ordinal', async () => {
    const run = request();
    run.reevaluate = async invocation => result(run, invocation);
    const report = await analyzeDecisionSensitivity(run);
    expect(report.status).toBe('completed');
    expect(report.rows.map(row => row.resourceUse)).toEqual([
      { backendCalls: 1, tokens: 12, costMicros: 10 },
      { backendCalls: 1, tokens: 12, costMicros: 10 },
    ]);
    expect(report.budget).toMatchObject({ backendCalls: 2, tokens: 24, costMicros: 20 });
  });

  it('CFX-BUDGET-03 reports actual overspend explicitly even on the last variant', async () => {
    const run = request();
    run.plan.variants = [run.plan.variants[0]!];
    run.plan.budgets.maxTokens = 100;
    run.reevaluate = async invocation => {
      const returned = result(run, invocation);
      returned.spec.evaluations.parcel!.spec.attempts[0]!.usage.inputTokens = 200;
      return returned;
    };
    const report = await analyzeDecisionSensitivity(run);
    expect(report.status).toBe('partial');
    expect(report.rows).toHaveLength(1);
    expect(report.budget).toMatchObject({ exhausted: true, tokens: 202 });
    expect(report.actionAuthorization).toBe('not-authorized');
  });

  it('CFX-STABILITY-01 records repeated-input movement separately from perturbations', async () => {
    const run = request();
    run.plan.baselineStability = { enabled: true, repeats: 1 };
    run.reevaluate = async invocation => {
      const returned = result(run, invocation);
      if (invocation.variantId.startsWith('baseline-')) returned.spec.outcome = { bay: 'b', loss: 100 };
      return returned;
    };
    const report = await analyzeDecisionSensitivity(run);
    expect(report.rows.map(row => [row.kind, row.deltas.outcomeChanged])).toEqual([
      ['baseline-stability', true], ['variant', false], ['variant', false],
    ]);
    expect(report.semantics).toBe('associative-sensitivity-not-causal');
    expect(report.warnings).toContain('not-correctness-proof');
  });

  it('CFX-IMMUTABLE-01 rejects tampering and action authority even after resealing', async () => {
    const run = request();
    run.reevaluate = async invocation => result(run, invocation);
    const report = await analyzeDecisionSensitivity(run);
    report.summary.changedOutcomes += 1;
    expect(() => validateSensitivityReport(report)).toThrow(/digest/);
    const invalid = { ...report, actionAuthorization: 'authorized' };
    const { digest: _digest, ...payload } = invalid;
    invalid.digest = sensitivityDigest(payload);
    expect(() => validateSensitivityReport(invalid)).toThrow(/schema/);
  });

  it('CFX-LOSS-01 replays a caller-authored loss matrix through existing rule priorities', async () => {
    const run = request();
    const probability = run.sourceResult.spec.evaluations.parcel!.spec.uncertainty!.distribution!['bay-a']!;
    // Rows are chosen bay, columns are true bay: [[0, false-positive cost], [false-negative cost, 0]].
    const original = [[0, 100], [100, 0]];
    const alternate = [[0, 10000], [100, 0]];
    const loss = (matrix: number[][], bay: number) => Math.round(probability * matrix[bay]![0]!
      + (1 - probability) * matrix[bay]![1]!);
    const rules = run.sourceRuleset.spec.rules;
    rules[0]!.priority = 10000 - loss(original, 0);
    rules[1]!.priority = 10000 - loss(original, 1);
    const path = '/ruleset/spec/rules/0/priority';
    const value = 10000 - loss(alternate, 0);
    expect(loss(original, 0)).toBeLessThan(loss(original, 1));
    expect(loss(alternate, 0)).toBeGreaterThan(loss(alternate, 1));
    // Re-pin this new example only; the retained corpus and its reports are never changed.
    const rulesetPin = artifactPin(run.sourceRuleset);
    run.sourceBinding.spec.ruleset = rulesetPin;
    const bindingPin = artifactPin(run.sourceBinding);
    run.sourceResult.spec.ruleset = rulesetPin;
    run.sourceResult.spec.binding = bindingPin;
    run.sourceResult.spec.evaluations.parcel!.spec.ruleset = rulesetPin;
    run.sourceResult.spec.evaluations.parcel!.spec.binding = bindingPin;
    Object.assign(run.plan.source, { ruleset: rulesetPin, binding: bindingPin, result: artifactPin(run.sourceResult) });
    run.plan.analysisKind = 'policy-replay';
    run.plan.budgets.maxBackendCalls = 0;
    run.plan.allowedPaths = [path];
    run.plan.pathDomains = [{ path, values: [value], sensitivity: 'public' }];
    run.plan.variants = [{ id: 'asymmetric-loss', changes: [{ path, value }] }];
    run.plan.privacy.summaryPrecisionBps = 1;
    const forbidden = vi.fn(() => { throw new Error('inference forbidden'); });
    run.reevaluate = forbidden;
    const report = await analyzeDecisionSensitivity(run);
    expect(report.status).toBe('completed');
    expect(report.rows[0]!.deltas).toMatchObject({ outcomeChanged: true, ruleChanged: true, acceptanceChanged: false });
    expect(report.budget.backendCalls).toBe(0);
    expect(forbidden).not.toHaveBeenCalled();
  });
});
