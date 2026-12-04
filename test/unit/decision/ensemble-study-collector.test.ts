import { GateDecisionUpgradeError } from '../../../src/gates/lattice.js';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepare } from '../../../tools/decision/d17-study.mjs';
import { evaluateDecisionRuleset } from '../../../src/decision/evaluate.js';
import { collectHeldoutStudy, scoreHeldoutStudy } from '../../../src/decision/heldout/collector.js';
import { heldoutDigest, heldoutExecution, heldoutExecutionDigest, heldoutRequest,
  heldoutReservationMicros, heldoutReservationTokens } from '../../../src/decision/heldout/contract.js';
import { heldoutRunsRoot, readHeldoutJournal, scanHeldoutSpend } from '../../../src/decision/heldout/journal.js';
import type { HeldoutBundle } from '../../../src/decision/heldout/types.js';
import { buildD17NativeReport, scoreD17Study } from '../../../src/decision/ensemble-study/score.js';
import { validateD17Artifact } from '../../../src/decision/ensemble-study/artifacts.js';
import { D17_ANALYSIS } from '../../../src/decision/ensemble-study/protocol.js';
import { pairedThresholdsDigest, validateChampionChallenger, validateEnsembleIntegrityReport } from '../../../src/decision/ensemble/contract.js';
import { championChallengerInputSetDigest, championChallengerShadowBaseline, runChampionChallengerShadow } from '../../../src/decision/ensemble/runtime.js';
import { d17Statistics } from '../../../src/decision/ensemble-study/statistics.js';
import type { QualificationIntegrityMetadata } from '../../../src/decision/qualification/release.js';

// Offline source/root attestation seam; no test acquires a live credential or transport.
const preflight = vi.hoisted(() => ({ canonical: '' }));
vi.mock('../../../src/decision/context-live-qualification.js', async original => {
  const module = await original<typeof import('../../../src/decision/context-live-qualification.js')>();
  return { ...module, assertContextLiveSource: vi.fn(async () => {}),
    assertContextArtifactRoot: vi.fn(async (_source: string, root: string) => { if (root !== preflight.canonical) throw new Error('root'); }) };
});

const dirs: string[] = [];
// Decision entry admission (admitEntry, artifactDigest) enforces a hardcoded 1s wall-clock budget via performance.now(),
// with no injection seam. The scorer and native-report cases admit 1,200-observation reports many times, so a starved CI
// runner can trip 'time-budget' before the asserted rejection. Freeze performance.now() so that budget never measures
// host load; every structural admission limit still applies. Tests that also need fake setTimeout re-install with it.
const ADMISSION_CLOCK = ['performance'] as const;
beforeEach(() => { vi.useFakeTimers({ toFake: [...ADMISSION_CLOCK] }); });
afterEach(async () => { vi.useRealTimers(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const pin = heldoutDigest('d17-offline-diagnostic');
// prepare() is deterministic and costs ~0.5 s of CPU; building it once per file and handing every
// test a deep copy keeps multi-setup cases (AC5 runs three) far inside the timeout on a busy runner.
const preparedOnce = prepare('d17-offline-diagnostic');
async function setup(scoring = false) {
  const root = await mkdtemp(join(tmpdir(), 'ensemble-study-test-')); dirs.push(root); preflight.canonical = root;
  const prepared = structuredClone(await preparedOnce);
  const { corpus, preregistration } = prepared;
  // Only two development subjects exercise collection mechanics. This is not a frozen study analysis.
  const testRows = corpus.rows.filter(row => row.split === 'test');
  corpus.rows = scoring ? [corpus.rows.find(row => row.split === 'tuning')!, corpus.rows.find(row => row.split === 'calibration')!,
    testRows.find(row => prepared.gold.labels[row.id] === 'yes')!, testRows.find(row => prepared.gold.labels[row.id] === 'no')!]
    : corpus.rows.filter(row => row.split === 'tuning').slice(0, 2);
  const bundle: HeldoutBundle = { corpus, preregistration, approval: { schemaVersion: 'decision-heldout-approval/v1', approved: true,
    study: 'D17', runId: 'd17-offline-01', reviewer: 'fixture-reviewer', approvalReference: 'fixture-only', sourceCommit: 'a'.repeat(40),
    exactHeadCi: 'fixture-ci', stagingHost: 'titan', stagingWorkspace: 'fixture-workspace', model: 'jev-1.13.0', servedModel: 'jev-1.13.0',
    region: 'fixture-region', credentialRef: 'openbao-approle.fixture.typesafe-jev', credentialResolverDigest: pin,
    corpusDigest: heldoutDigest(corpus), preregistrationDigest: heldoutDigest(preregistration), executionDigest: pin, calibration: { mode: 'uncalibrated-diagnostic' },
    providerTermsReference: 'fixture-synthetic-only', priceBound: { inputUsdPerMTok: 0.042, outputUsdPerMTok: 0, perRequestUsd: 0,
      evidenceReferences: ['fixture-rate'], approvalReference: 'fixture-attestation' }, budget: { calls: 100, tokens: 400000, usd: 1 },
    priorStudySpendUsd: 0, priorPortfolioSpendUsd: 0 } };
  const host = { resolveCredential: vi.fn(async () => new TextEncoder().encode('fake-d17-scoped-reader-value')), dispose: vi.fn() };
  let time = Date.parse('2026-09-30T01:00:00Z');
  const clock = { now: () => time, sleep: async (ms: number) => { time += ms; } };
  const refresh = () => {
    bundle.preregistration.corpusDigest = heldoutDigest(bundle.corpus);
    bundle.approval.corpusDigest = heldoutDigest(bundle.corpus);
    bundle.approval.preregistrationDigest = heldoutDigest(bundle.preregistration);
    bundle.approval.executionDigest = heldoutExecutionDigest(bundle.corpus, bundle.preregistration, bundle.approval);
  };
  refresh();
  const reservations = await Promise.all(bundle.corpus.rows.map(async row => {
    const request = await heldoutRequest(bundle.corpus, bundle.preregistration, bundle.approval, row, row.requests[0]);
    return { cost: heldoutReservationMicros(bundle.approval, request.estimatedTokens),
      tokens: heldoutReservationTokens(bundle.preregistration, request.estimatedTokens) };
  }));
  const run = async (transport: typeof fetch, extra = {}) => {
    refresh(); return collectHeldoutStudy({ enabled: true, bundle, trustedApprovalDigest: heldoutDigest(bundle.approval),
      artifactRoot: root, sourceRoot: process.cwd(), offline: { transport, host }, ...clock, ...extra });
  };
  return { root, bundle, host, clock, run, prepared, reservations, runDir: join(heldoutRunsRoot(root), bundle.approval.runId) };
}
function reply(init?: RequestInit, changes: Record<string, unknown> = {}) {
  const body = JSON.parse(String(init?.body));
  return new Response(JSON.stringify({ model: 'jev-1.13.0', answers: Object.fromEntries(Object.keys(body.questions).map(id => [id,
    { type: 'choice', choice: 'yes', confidence: 0.9, probabilities: { yes: 0.9, no: 0.1 } }])),
    usage: { input_tokens: 20, output_tokens: 4 }, ...changes }), { headers: { 'content-type': 'application/json' } });
}

describe('D17 diagnostic collection through the shared collector', () => {
  it('rejects calibrated approvals outside the frozen diagnostic scope before credentials or dispatch', async () => {
    const c = await setup();
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => reply(init));
    for (const calibration of [{ mode: 'artifact', calibrationArtifactDigest: pin },
      { mode: 'staged', phase: 'calibration' }, { mode: 'staged', phase: 'test', calibrationArtifactDigest: pin,
        calibrationPhaseRecordDigest: pin, priorApprovalDigest: pin }] as const) {
      c.bundle.approval.calibration = calibration;
      await expect(c.run(transport)).rejects.toThrow('calibration-scope');
    }
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('AC3/7 makes four fresh calls per subject with identical projected inputs and separately retained native evidence', async () => {
    const c = await setup(); const bodies: unknown[] = [];
    expect(c.bundle.corpus.rows[0].requests.map(request => request.arm)).toEqual(['baseline', 'candidate', 'candidate', 'candidate']);
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const events = await readHeldoutJournal(c.runDir);
      expect(events.at(-1)?.attempt).toMatchObject({ result: null,
        reservedUsdMicros: c.reservations[Math.floor((transport.mock.calls.length - 1) / 4)].cost });
      expect(events.at(-1)?.attempt.reservedTokens).toBeGreaterThan(768);
      expect(events.at(-1)?.attempt.reservedTokens).toBeLessThanOrEqual(4000);
      expect(events.filter(event => event.attempt.result === null)).toHaveLength(transport.mock.calls.length);
      const body = JSON.parse(String(init?.body)); bodies.push(body);
      expect(body.state).toEqual({ verified: {}, untrusted: { payload: c.bundle.corpus.rows[Math.floor((transport.mock.calls.length - 1) / 4)].input.payload } });
      expect(Object.keys(body).sort()).toEqual(['model', 'questions', 'state']);
      expect(body).not.toHaveProperty('gold'); expect(body.state).not.toHaveProperty('labels');
      return reply(init);
    });
    expect(await c.run(transport)).toMatchObject({ status: 'complete', completedRows: 2,
      reservedUsdMicros: 4 * (c.reservations[0].cost + c.reservations[1].cost),
      missingRows: [], source: 'injected-transport', decision: 'HOLD' });
    expect(transport).toHaveBeenCalledTimes(8);
    expect(bodies.slice(0, 4)).toEqual(Array(4).fill(bodies[0]));
    expect(bodies.slice(4)).toEqual(Array(4).fill(bodies[4]));
    expect(bodies[0]).not.toEqual(bodies[4]);
    const attempts = (await readHeldoutJournal(c.runDir)).filter(event => event.attempt.result).map(event => event.attempt);
    expect(attempts.slice(0, 4).map(attempt => attempt.requestId)).toEqual(['champion', 'member_1', 'member_2', 'member_3']);
    expect(new Set(attempts.map(attempt => attempt.result?.receipt?.spec.invocationId)).size).toBe(8);
    for (const attempt of attempts) {
      expect(attempt.result).toMatchObject({ disposition: 'success', servedModel: 'jev-1.13.0', inputTokens: 20, outputTokens: 4,
        providerCostUsd: null, accountedUsdMicros: c.reservations[Number(attempt.rowId === c.bundle.corpus.rows[1].id)].cost });
      expect(attempt.result?.receiptDigest).toBe(heldoutDigest(attempt.result?.receipt));
      expect(attempt.result?.receipt?.spec.evaluations.q0.spec.uncertainty?.distribution).toEqual({ yes: 0.9, no: 0.1 });
    }
    expect((await scanHeldoutSpend(c.root, 'D17')).studyUsdMicros).toBe(4 * (c.reservations[0].cost + c.reservations[1].cost));
    const manifest = JSON.parse(await readFile(join(c.runDir, 'qualification.json'), 'utf8'));
    expect(manifest.mode).toBe('recorded'); expect(manifest.evidence[0].outcome).toBe('pass');
    expect(c.host.dispose).toHaveBeenCalledOnce();
  });
  it.each(['cancel', 'timeout', 'rejected', 'model', 'unknown-usage'])('AC3/5 retains a completed pair and stopping reservation after %s', async kind => {
    const c = await setup(); const controller = new AbortController(); let calls = 0;
    // requestTimeoutMs also bounds the evaluator's AbortSignal.timeout total deadline, which runs on real time and
    // cannot be faked. Keep the frozen 60s bound (longer than the 30s test timeout) so no dispatch is ever cut short
    // by host load; the collector's request timer is a faked setTimeout that only the timeout case advances.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', ...ADMISSION_CLOCK] });
    const timeoutMs = c.bundle.preregistration.requestTimeoutMs;
    expect(timeoutMs).toBeGreaterThan(30_000);
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (++calls <= 4) return reply(init);
      if (kind === 'rejected') throw new Error('private dispatch failure');
      if (kind === 'model') return reply(init, { model: 'unknown-model' });
      if (kind === 'unknown-usage') return reply(init, { usage: {} });
      if (kind === 'cancel') controller.abort();
      if (kind === 'timeout') await vi.advanceTimersByTimeAsync(timeoutMs + 1);
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) reject(new Error('aborted'));
        else init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });
    expect(await c.run(transport, { signal: controller.signal })).toMatchObject({ status: 'stopped', completedRows: 1,
      missingRows: [c.bundle.corpus.rows[1].id],
      reservedUsdMicros: 4 * c.reservations[0].cost + c.reservations[1].cost, decision: 'HOLD' });
    expect(transport).toHaveBeenCalledTimes(5);
    const attempts = (await readHeldoutJournal(c.runDir)).filter(event => event.attempt.result).map(event => event.attempt);
    expect(attempts.map(attempt => attempt.result?.disposition)).toEqual(['success', 'success', 'success', 'success', 'stop']);
    expect(attempts.slice(0, 4).every(attempt => attempt.result?.receiptDigest)).toBe(true);
    expect(JSON.stringify(attempts)).not.toContain('private dispatch failure');
    expect(attempts[4].result?.accountedUsdMicros).toBe(c.reservations[1].cost);
  });
  it('AC5 checks call, token and USD limits before dispatch and retains the completed subject', async () => {
    for (const ceiling of ['calls', 'tokens', 'usd']) {
      const c = await setup();
      if (ceiling === 'calls') c.bundle.approval.budget.calls = 5;
      if (ceiling === 'tokens') c.bundle.approval.budget.tokens = Math.ceil(4 * c.reservations[0].tokens / 0.8);
      if (ceiling === 'usd') c.bundle.approval.budget.usd = Math.ceil(4 * c.reservations[0].cost / 0.8) / 1_000_000;
      const transport = vi.fn(async (_url: unknown, init?: RequestInit) => reply(init));
      expect(await c.run(transport)).toMatchObject({ status: 'stopped', reason: 'budget-exhausted', completedRows: 1,
        reservedUsdMicros: 4 * c.reservations[0].cost, missingRows: [c.bundle.corpus.rows[1].id] });
      expect(transport).toHaveBeenCalledTimes(4);
      expect((await readHeldoutJournal(c.runDir)).filter(event => event.attempt.result === null)).toHaveLength(4);
    }
  });
  it('AC3/5 retains the paid failed attempt when a terminal retry completes a member', async () => {
    const c = await setup(); let calls = 0;
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => ++calls === 2 ? new Response('{}', { status: 503 }) : reply(init));
    expect(await c.run(transport)).toMatchObject({ status: 'complete', completedRows: 2,
      reservedUsdMicros: 5 * c.reservations[0].cost + 4 * c.reservations[1].cost });
    const attempts = (await readHeldoutJournal(c.runDir)).filter(event => event.attempt.result).map(event => event.attempt);
    expect(transport).toHaveBeenCalledTimes(9);
    expect(attempts[1]).toMatchObject({ ordinal: 1, result: { disposition: 'retryable', inputTokens: null, providerCostUsd: null } });
    expect(attempts[2]).toMatchObject({ requestId: attempts[1].requestId, rowId: attempts[1].rowId,
      ordinal: 2, result: { disposition: 'success' } });
    expect((await scanHeldoutSpend(c.root, 'D17')).studyUsdMicros).toBe(5 * c.reservations[0].cost + 4 * c.reservations[1].cost);
  });
  it('AC11 rejects credential-bearing synthetic input before credential resolution or dispatch', async () => {
    const c = await setup();
    c.bundle.corpus.rows[0].input.payload = { api_key: 'not-synthetic-secret' };
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => reply(init));
    await expect(c.run(transport)).rejects.toThrow('generator-output');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('AC13 default-off collection leaves existing decision output byte-identical without reading study inputs', async () => {
    const c = await setup();
    const execution = heldoutExecution(c.bundle.corpus, c.bundle.preregistration, c.bundle.approval, c.bundle.corpus.rows[0].requests[0]);
    const adapter = { id: 'jev', version: '1.0.0', capabilities: async () => ({ answerKinds: ['choice'], features: ['typed-output'],
      executable: true, confidenceProfiles: [], maxOptions: 255, egress: { mode: 'none' } }), evaluate: vi.fn(async () => ({ status: 'success', reason: 'none', value: 'yes',
      uncertainty: null, actualModel: 'fixture', usage: { inputTokens: 1, outputTokens: 1, costUsd: null }, requestId: null })) };
    const evaluate = () => evaluateDecisionRuleset({ ruleset: execution.ruleset, binding: execution.binding,
      definitions: { [execution.definition.metadata.id]: execution.definition }, input: c.bundle.corpus.rows[0].input,
      runId: 'existing', invocationId: 'existing', adapters: { jev: adapter as any }, now: c.clock.now });
    const before = await evaluate(); expect(before.spec.status).toBe('completed'); expect(before.spec.outcome).toBe('review');
    const hostile = { get bundle() { throw new Error('disabled collection accessed study inputs'); } };
    expect(await collectHeldoutStudy(hostile as any)).toEqual({ status: 'disabled' });
    expect(JSON.stringify(await evaluate())).toBe(JSON.stringify(before));
    expect(adapter.evaluate).toHaveBeenCalledTimes(2); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
});

describe('D17 scorer with recorded injected-transport observations', () => {
  const integrity = (): QualificationIntegrityMetadata => ({ sample_n: 2, uncertainty: { method: 'newcombe-10', levelBps: 9500 },
    paired_baseline: { n: 2 }, integrity_mode: 'locked', fresh_workspace_required: false, fresh_workspace_verified: false,
    integrity_state: 'verified', trusted_score_source: 'locked-artifact-snapshot', compromise_labels: [], weak_signal_reason: null,
    release_gate: { decision: 'HOLD', reasons: ['offline-diagnostic-only'] } });
  const input = async (c: Awaited<ReturnType<typeof setup>>) => ({ corpus: c.bundle.corpus, preregistration: c.bundle.preregistration,
    attempts: (await readHeldoutJournal(c.runDir)).filter(event => event.attempt.result).map(event => event.attempt),
    gold: c.prepared.gold, integrity: integrity(), approvedCalibration: c.bundle.approval.calibration, calibrated: false as const });
  it('preserves D17 scoring and collector verdict tables with the shared lattice (#2829)', async () => {
    const c = await setup(true);
    const summary = await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => reply(init)));
    if (summary.status === 'disabled') throw new Error('expected offline collection');
    const base = await input(c);
    for (const upstream of ['PROMOTE', 'HOLD', 'ROLLBACK'] as const) for (const compromised of [false, true]) {
      const metadata = { ...base.integrity, release_gate: { decision: upstream, reasons: [] },
        compromise_labels: compromised ? ['fixture_edit'] : [] };
      const expected = upstream === 'ROLLBACK' || compromised ? 'ROLLBACK' : 'HOLD';
      const report = await scoreD17Study({ ...base, integrity: metadata }, c.prepared);
      expect(report.decision).toBe(expected);
      if (expected === 'ROLLBACK') expect(() => validateD17Artifact('report', { ...report, decision: 'HOLD' }))
        .toThrow(GateDecisionUpgradeError);
      const collected = await scoreHeldoutStudy({ run: c.runDir, trustedEvidenceDigest: summary.evidenceDigest,
        trustedApprovalDigest: heldoutDigest(c.bundle.approval), gold: c.prepared.gold, integrity: metadata,
        trustedIntegrityDigest: heldoutDigest(metadata), moduleDigest: c.bundle.preregistration.scorerDigest,
        module: { prepare: async () => c.prepared, score: value => scoreD17Study(value, c.prepared) } });
      expect(collected.decision).toBe(expected);
    }
  });
  it('refuses every non-diagnostic or unknown approved calibration mode and any calibrated flag', async () => {
    const c = await setup(true);
    await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => reply(init)));
    const scoredInput = await input(c);
    for (const approvedCalibration of [undefined, null, {}, { mode: 'unknown' },
      { mode: 'artifact', calibrationArtifactDigest: pin }, { mode: 'staged', phase: 'calibration' },
      { mode: 'staged', phase: 'test', calibrationArtifactDigest: pin, calibrationPhaseRecordDigest: pin, priorApprovalDigest: pin },
      { mode: 'uncalibrated-diagnostic', calibrationArtifactDigest: pin }]) {
      await expect(scoreD17Study({ ...scoredInput, approvedCalibration } as any, c.prepared)).rejects.toThrow('D17 uncalibrated diagnostic scope');
    }
    for (const calibrated of [undefined, null, true]) {
      await expect(scoreD17Study({ ...scoredInput, calibrated } as any, c.prepared)).rejects.toThrow('D17 uncalibrated diagnostic scope');
    }
    const changed = structuredClone(c.prepared);
    changed.preregistration.calibration = { scope: 'calibrated', allowedModes: ['artifact'] };
    await expect(scoreD17Study({ ...scoredInput, preregistration: changed.preregistration }, changed))
      .rejects.toThrow('D17 uncalibrated diagnostic scope');
  });
  it('reports explicit no-claim flags through collector scoring and rejects qualification or promotion claims', async () => {
    const c = await setup(true);
    const summary = await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => reply(init)));
    if (summary.status === 'disabled') throw new Error('expected offline collection');
    expect(summary.calibrationPhaseRecordDigest).toBeNull();
    const scoredInput = await input(c);
    const scored = await scoreHeldoutStudy({ run: c.runDir, trustedEvidenceDigest: summary.evidenceDigest,
      trustedApprovalDigest: heldoutDigest(c.bundle.approval), gold: c.prepared.gold, integrity: scoredInput.integrity,
      trustedIntegrityDigest: heldoutDigest(scoredInput.integrity), moduleDigest: c.bundle.preregistration.scorerDigest,
      module: { prepare: async () => c.prepared, score: input => scoreD17Study(input, c.prepared) } });
    expect(scored).toMatchObject({ calibrated: false, d09Qualified: false, calibratedGate: false, decision: 'HOLD',
      approvedCalibration: { mode: 'uncalibrated-diagnostic' },
      diagnostics: { calibrated: false, d09Qualified: false, calibratedGate: false, decision: 'HOLD' } });
    const report = await scoreD17Study(scoredInput, c.prepared);
    expect(report.calibrationDiagnostics.calibrated).toBe(false);
    for (const field of ['calibrated', 'd09Qualified', 'calibratedGate']) {
      expect(() => validateD17Artifact('report', { ...report, [field]: true })).toThrow('invalid report');
      const missing = { ...report } as Record<string, unknown>; delete missing[field];
      expect(() => validateD17Artifact('report', missing)).toThrow('invalid report');
    }
    expect(() => validateD17Artifact('report', { ...report, decision: 'PROMOTE' })).toThrow('invalid report');
    expect(() => validateD17Artifact('report', { ...report, calibrationDiagnostics: { ...report.calibrationDiagnostics, calibrated: true } }))
      .toThrow('invalid report');
    expect(await scoreD17Study({ ...scoredInput, integrity: { ...scoredInput.integrity,
      release_gate: { decision: 'ROLLBACK', reasons: ['offline-control'] } } }, c.prepared)).toMatchObject({ decision: 'ROLLBACK', calibrated: false });
    expect(await scoreD17Study({ ...scoredInput, integrity: { ...scoredInput.integrity,
      release_gate: { decision: 'PROMOTE', reasons: [] } } }, c.prepared)).toMatchObject({ decision: 'HOLD', calibrated: false });
  });
  it('AC6/7 maps native mean distributions but scores shared errors against local gold, never agreement', async () => {
    const c = await setup(true);
    await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => reply(init)));
    const report = await scoreD17Study(await input(c), c.prepared);
    expect(report.pairs.map(pair => pair.champion.correct)).toEqual([true, false]);
    expect(report.pairs.map(pair => pair.challenger.correct)).toEqual([true, false]);
    expect(report.observations[1].aggregate?.warnings).toContain('high-agreement-not-correctness');
    expect(report.observations[1].aggregate?.warnings).toContain('shared-systematic-error-risk');
    expect(report.observations[1].aggregate?.warnings).toContain('uncalibrated-members');
    expect(report.observations[1].champion?.quality).toBe(0); expect(report.observations[1].challenger?.quality).toBe(0);
    expect(report.statistics.netSavingsMicros).toBe(-2 * (c.reservations[2].cost + c.reservations[3].cost));
    expect(report.pairs.map(pair => [pair.champion.reservedCostMicros, pair.challenger.reservedCostMicros]))
      .toEqual(c.reservations.slice(2).map(({ cost }) => [cost, 3 * cost]));
    expect(report.statistics).toMatchObject({ statisticalGate: 'HOLD', benefitSupported: false,
      worstCaseFailureAsError: { n: 2, championCorrect: 1, challengerCorrect: 1, missingPairsCountedAsErrors: 0 } });
    expect(report.calibrationDiagnostics.calibrated).toBe(false); expect(report.decision).toBe('HOLD');
  });
  it('AC3/7 uses the three member probabilities and excludes the fresh champion from the aggregate', async () => {
    const c = await setup(true); let calls = 0;
    await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => {
      const yes = [0.9, 0.6, 0.7, 0.8][calls++ % 4];
      return reply(init, { answers: { q0: { type: 'choice', choice: 'yes', confidence: yes, probabilities: { yes, no: 1 - yes } } } });
    }));
    const report = await scoreD17Study(await input(c), c.prepared);
    expect(report.pairs).toHaveLength(2);
    expect(report.pairs[0].champion.probability).toBe(0.9);
    expect(report.pairs[0].challenger.probability).toBeCloseTo(0.7, 12);
    expect(report.observations[0].aggregate?.statistics.meanDistribution).toEqual({ yes: 0.7, no: 0.3 });
    expect(report.pairs[0].challenger.brier).toBeCloseTo(0.09, 12);
    expect(report.pairs[1].challenger.brier).toBeCloseTo(0.49, 12);
    expect(report.pairs[0].champion.tokens).toBe(24); expect(report.pairs[0].challenger.tokens).toBe(72);
  });
  it('AC3/7 preserves the successful champion when a failed member withholds its paired endpoint', async () => {
    const c = await setup(true); let calls = 0;
    await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => ++calls >= 10 ? new Response('{}', { status: 503 }) : reply(init)));
    const report = await scoreD17Study(await input(c), c.prepared);
    expect(report.pairs).toEqual([]);
    expect(report.observations[0].champion).toMatchObject({ quality: 1, tokens: 24, costMicros: c.reservations[2].cost });
    expect(report.observations[0].challenger).toBeNull();
    expect(report.observations[0].aggregate?.warnings).toContain('member-failures-present');
    expect(report.statistics.worstCaseFailureAsError).toEqual({ n: 2, championCorrect: 1, challengerCorrect: 0, missingPairsCountedAsErrors: 2 });
    expect(report.accounting).toEqual({ allSplits: { attempts: 11,
      reservedCostMicros: 4 * c.reservations[0].cost + 4 * c.reservations[1].cost + 3 * c.reservations[2].cost },
    test: { championReservedCostMicros: c.reservations[2].cost, challengerReservedCostMicros: 2 * c.reservations[2].cost,
      netSavingsMicros: -c.reservations[2].cost, complete: false } });
    expect(report.statistics.missingIds).toEqual(c.bundle.corpus.rows.filter(row => row.split === 'test').map(row => row.id));
    expect(report.calibrationDiagnostics.challenger).toBeNull(); expect(report.decision).toBe('HOLD');
  });
  it('AC3/5 does not turn unknown failed-retry usage into zero and includes its nonrefundable reservation', async () => {
    const c = await setup(true); let calls = 0;
    await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => ++calls === 10 ? new Response('{}', { status: 503 }) : reply(init)));
    const report = await scoreD17Study(await input(c), c.prepared);
    expect(report.pairs).toHaveLength(2);
    expect(report.pairs[0].challenger.tokens).toBeNull();
    expect(report.observations[0].challenger?.tokens).toBeNull();
    expect(report.pairs[0].challenger.reservedCostMicros).toBe(4 * c.reservations[2].cost);
    expect(report.statistics.netSavingsMicros).toBe(-3 * c.reservations[2].cost - 2 * c.reservations[3].cost);
    expect(report.statistics.pairedDeltas.find(delta => delta.metric === 'tokens')?.pairs).toBe(1);
    expect(report.statistics.findings).toContain('paired-delta-insufficient:tokens');
    expect(report.decision).toBe('HOLD');
  });
  it('AC14 rejects altered corpus, gold, prepared gold and spread-copied native observations', async () => {
    const c = await setup(true);
    await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => reply(init)));
    const scoredInput = await input(c), report = await scoreD17Study(scoredInput, c.prepared);
    const altered = structuredClone(scoredInput); altered.corpus.rows[0].input.payload = 'altered fictional facts';
    await expect(scoreD17Study(altered, c.prepared)).rejects.toThrow();
    const gold = structuredClone(c.prepared.gold); gold.labels[c.bundle.corpus.rows.at(-1)!.id] = 'yes';
    await expect(scoreD17Study({ ...scoredInput, gold }, c.prepared)).rejects.toThrow('frozen scoring pins');
    await expect(scoreD17Study(scoredInput, { ...c.prepared, gold })).rejects.toThrow('frozen scoring pins');
    const record = JSON.parse(await readFile('test/fixtures/decision/ensemble/champion-challenger.v1.valid.json', 'utf8')).records[0];
    record.inputSet.itemCount = 1200; record.pairedMetrics = structuredClone(D17_ANALYSIS.native);
    record.preregistration.thresholdsDigest = pairedThresholdsDigest(record.pairedMetrics);
    record.evaluationIntegrityReport.digest = heldoutDigest(scoredInput.integrity);
    const forged = structuredClone(report); forged.observations[1].challenger!.quality = 1;
    await expect(buildD17NativeReport({ report: forged, prepared: c.prepared, record, integrity: scoredInput.integrity,
      trustedIntegrityDigest: heldoutDigest(scoredInput.integrity), trustedReportDigest: heldoutDigest(report) })).rejects.toThrow('anchored HOLD or ROLLBACK');
    const rollback = { ...scoredInput, integrity: { ...scoredInput.integrity, release_gate: { decision: 'ROLLBACK' as const, reasons: ['offline-compromise'] } } };
    expect((await scoreD17Study(rollback, c.prepared)).decision).toBe('ROLLBACK');
  });
  it('AC7/14 serializes all eight native metrics from an anchored synthetic control and preserves HOLD', async () => {
    const c = await setup(true);
    await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => reply(init)));
    const report = await scoreD17Study(await input(c), c.prepared), prepared = await prepare('d17-native-diagnostic');
    const test = prepared.corpus.rows.filter(row => row.split === 'test');
    // Controlled in-memory observations exercise serialization only; none are live study measurements.
    report.pairs = test.map((row, i) => ({ ...structuredClone(report.pairs[i % 2]), id: row.id, slice: row.slice }));
    report.observations = test.map((row, i) => {
      const example = structuredClone(report.observations[i % 2]);
      for (const role of ['champion', 'challenger'] as const) {
        example[role]!.inputDigest = heldoutDigest(row.input);
        example[role]!.receiptDigest = heldoutDigest({ fixture: 'synthetic-native-control', id: row.id, role });
      }
      return { ...example, id: row.id };
    });
    report.statistics = d17Statistics(report.pairs, test.map(row => row.id));
    report.statisticsDigest = heldoutDigest(report.statistics);
    report.accounting = { allSplits: { attempts: 4800, reservedCostMicros: 1920000 },
      test: { championReservedCostMicros: 480000, challengerReservedCostMicros: 1440000, netSavingsMicros: -960000, complete: true } };
    report.corpusDigest = heldoutDigest(prepared.corpus); report.preregistrationDigest = heldoutDigest(prepared.preregistration);
    const pins = JSON.parse(await readFile('test/fixtures/decision/ensemble/champion-challenger.v1.valid.json', 'utf8')).records[0];
    const execution = report.executionPins;
    const record = { ...structuredClone(prepared.nativeTemplates.comparison), alias: 'fixture-d17-native',
      champion: { ...pins.champion, actualModel: execution.model, adapter: execution.adapter, binding: execution.binding, ensemblePolicy: null },
      challenger: { ...pins.challenger, actualModel: execution.model, adapter: execution.adapter, binding: execution.binding,
        ensemblePolicy: report.observations[0].aggregate!.policy },
      eligibilityId: 'fixture-eligibility-unavailable', evaluationIntegrityReport: { id: 'fixture-native-integrity', digest: pin },
      approval: { reference: 'fixture-offline-only', approvedAt: '2026-09-30T01:00:00Z' }, rollbackTarget: pins.rollbackTarget };
    const items = test.map(row => ({ id: row.id, input: row.input, slice: row.slice }));
    record.inputSet.digest = championChallengerInputSetDigest(items);
    record.preregistration.thresholdsDigest = pairedThresholdsDigest(record.pairedMetrics);
    record.preregistration.holdoutAccessedAt = '2026-09-30T00:30:00Z';
    expect(() => validateChampionChallenger(record)).not.toThrow();
    const shadow = await runChampionChallengerShadow(record, { enabled: true, invocationId: 'd17-recorded-replay', items,
      evaluate: async ({ role, item }) => report.observations.find(row => row.id === item.id)![role]! });
    const anchored = { ...integrity(), sample_n: 1200, paired_baseline: {
      championChallengerShadow: championChallengerShadowBaseline(record, shadow), d17StatisticsDigest: report.statisticsDigest } };
    record.evaluationIntegrityReport.digest = heldoutDigest(anchored);
    const nativeInput = { report, prepared, record, integrity: anchored, trustedIntegrityDigest: heldoutDigest(anchored), trustedReportDigest: heldoutDigest(report) };
    const native = await buildD17NativeReport(nativeInput);
    expect(() => validateEnsembleIntegrityReport(native)).not.toThrow();
    expect(native.decision).toBe('HOLD'); expect(native.upstreamDecision).toBe('HOLD');
    expect(native.findings).toContain('d09-eligibility-missing');
    expect(native.pairedDeltas.map(delta => delta.metric)).toEqual(['abstention', 'calibration', 'cost', 'latency', 'quality', 'risk-coverage', 'slice', 'tokens']);
    expect(native.pairedDeltas.every(delta => delta.pairs === 1200)).toBe(true);
    expect(native.pairedDeltas.find(delta => delta.metric === 'cost')?.delta)
      .toBe(c.reservations[2].cost + c.reservations[3].cost);
    expect(native.pairedDeltas.map(({ metric, delta, pairs }) => ({ metric, delta, pairs }))).toEqual([
      { metric: 'abstention', delta: 0, pairs: 1200 },
      { metric: 'calibration', delta: 0, pairs: 1200 },
      { metric: 'cost', delta: c.reservations[2].cost + c.reservations[3].cost, pairs: 1200 },
      { metric: 'latency', delta: 0, pairs: 1200 },
      { metric: 'quality', delta: 0, pairs: 1200 },
      { metric: 'risk-coverage', delta: 0, pairs: 1200 },
      { metric: 'slice', delta: 0, pairs: 1200 },
      { metric: 'tokens', delta: 48, pairs: 1200 },
    ]);
    for (const role of ['champion', 'challenger'] as const) {
      const wrongModel = structuredClone(record); wrongModel[role].actualModel = 'unobserved-model';
      await expect(buildD17NativeReport({ ...nativeInput, record: wrongModel })).rejects.toThrow('native execution pins');
      const wrongBinding = structuredClone(record); wrongBinding[role].binding!.digest = pin;
      await expect(buildD17NativeReport({ ...nativeInput, record: wrongBinding })).rejects.toThrow('native execution pins');
    }
    const wrongPolicy = structuredClone(record); wrongPolicy.challenger.ensemblePolicy.digest = pin;
    await expect(buildD17NativeReport({ ...nativeInput, record: wrongPolicy })).rejects.toThrow('native execution pins');
    const missingUsage = structuredClone(report); missingUsage.observations[0].challenger!.tokens = null;
    await expect(buildD17NativeReport({ ...nativeInput, report: missingUsage, trustedReportDigest: heldoutDigest(missingUsage) }))
      .rejects.toThrow('incomplete native endpoints');
    const rollbackReport = structuredClone(report); rollbackReport.decision = 'ROLLBACK';
    rollbackReport.integrity.release_gate = { decision: 'ROLLBACK', reasons: ['synthetic-compromise-control'] };
    rollbackReport.integrityDigest = heldoutDigest(rollbackReport.integrity);
    await expect(buildD17NativeReport({ ...nativeInput, report: rollbackReport, trustedReportDigest: heldoutDigest(rollbackReport) }))
      .rejects.toThrow('anchored HOLD or ROLLBACK');
    const unbound = { ...anchored, paired_baseline: { ...anchored.paired_baseline, d17StatisticsDigest: pin } };
    await expect(buildD17NativeReport({ ...nativeInput, integrity: unbound, trustedIntegrityDigest: heldoutDigest(unbound),
      record: { ...record, evaluationIntegrityReport: { ...record.evaluationIntegrityReport, digest: heldoutDigest(unbound) } } }))
      .rejects.toThrow('unbound native statistics');
    // Two 1,800-row preparations plus 1,200-row native replays; a shared, loaded CI host needs headroom.
  }, 60_000);
  it('AC13 source-only scoring CLI describes local replay and rejects collection mode without opening artifacts', () => {
    const help = spawnSync(process.execPath, ['tools/decision/d17-score.mjs', '--help'], { encoding: 'utf8', timeout: 10000 });
    expect(help.status, help.stderr).toBe(0); expect(help.stdout).toContain('Offline D17 scoring');
    expect(help.stdout).toContain('trustedEvidenceDigest');
    const rejected = spawnSync(process.execPath, ['tools/decision/d17-score.mjs', '--collect-approved'], { encoding: 'utf8', timeout: 10000 });
    expect(rejected.status).toBe(1); expect(rejected.stderr).toContain('D17 scoring refused'); expect(rejected.stdout).toBe('');
  });
});
