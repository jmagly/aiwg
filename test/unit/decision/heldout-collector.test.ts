import { setup, reply, fake, pin, preflight } from './heldout-collector-fixtures.js';
import { readFile, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { collectHeldoutStudy, scoreHeldoutStudy } from '../../../src/decision/heldout/collector.js';
import { heldoutDigest, heldoutReservationMicros, validateHeldoutBundle } from '../../../src/decision/heldout/contract.js';
import { heldoutRunsRoot, readHeldoutJournal, scanHeldoutSpend } from '../../../src/decision/heldout/journal.js';
import type { HeldoutStudyModule } from '../../../src/decision/heldout/types.js';
import { evaluateDecisionRuleset } from '../../../src/decision/evaluate.js';
import { heldoutExecution } from '../../../src/decision/heldout/contract.js';
import { prepare } from '../../../agentic/code/addons/decision-engine/examples/heldout-collector-offline.mjs';

// Shared collector acceptance criteria 1-8; these are plumbing controls, never study quality evidence.
describe('held-out collector contract and default-off isolation', () => {
  it('AC1 rejects unknown/null price, approval, calibration and membership fields', async () => {
    const { bundle, refresh } = await setup();
    for (const mutate of [
      (b: any) => { b.unregistered = true; },
      (b: any) => { b.approval.priceBound.inputUsdPerMTok = null; },
      (b: any) => { b.approval.priceBound.outputUsdPerMTok = null; },
      (b: any) => { b.approval.priceBound.outputTokenBound = null; },
      (b: any) => { b.approval.priceBound.outputTokenBound = -1; },
      (b: any) => { b.approval.priceBound.evidenceReferences = []; },
      (b: any) => { b.approval.priceBound.extra = true; },
      (b: any) => { b.approval.calibration = null; },
      (b: any) => { b.approval.approvalReference = ''; },
      (b: any) => { b.corpus.rows[1].familyId = b.corpus.rows[0].familyId; b.corpus.rows[1].split = 'calibration'; },
    ]) {
      const bad = structuredClone(bundle); mutate(bad);
      expect(() => validateHeldoutBundle(bad, heldoutDigest(bad.approval))).toThrow();
    }
    refresh(); expect(() => validateHeldoutBundle(bundle, heldoutDigest(bundle.approval))).not.toThrow();
    expect(heldoutReservationMicros(bundle.approval, 4000)).toBe(400);
    bundle.approval.priceBound.inputUsdPerMTok = 2; bundle.approval.priceBound.perRequestUsd = 0.001;
    bundle.approval.priceBound.outputTokenBound = 100;
    expect(heldoutReservationMicros(bundle.approval, 4000)).toBe(9000);
  });
  it('AC8 refuses non-synthetic and credential-bearing payloads before credential resolution', async () => {
    const context = await setup(); const transport = fake();
    (context.bundle.corpus as any).syntheticOnly = false;
    await expect(context.run(transport)).rejects.toThrow();
    context.bundle.corpus.syntheticOnly = true;
    context.bundle.corpus.rows[0].input.payload = { api_key: 'not-synthetic-secret' };
    await expect(context.run(transport)).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled(); expect(context.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('AC5 binds frozen inputs, bounds request size, and enforces exact source/root and the env gate', async () => {
    const c = await setup(); const transport = fake();
    await expect(collectHeldoutStudy({ enabled: true, bundle: c.bundle, trustedApprovalDigest: pin, sourceRoot: process.cwd(), artifactRoot: c.root,
      offline: { transport, host: c.host } })).rejects.toThrow();
    preflight.failSource = true; await expect(c.run(transport)).rejects.toThrow(); preflight.failSource = false;
    await expect(c.run(transport, { artifactRoot: join(c.root, 'nested') })).rejects.toThrow();
    const old = process.env.AIWG_DECISION_HELDOUT_LIVE; delete process.env.AIWG_DECISION_HELDOUT_LIVE;
    try { await expect(c.run(transport, { offline: undefined })).rejects.toThrow('live-gate'); }
    finally { if (old !== undefined) process.env.AIWG_DECISION_HELDOUT_LIVE = old; }
    c.bundle.corpus.definitions[0].spec.question = 'x'.repeat(4001);
    await expect(c.run(transport)).rejects.toThrow('payload-bound');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('AC5 disabled collection leaves existing decision bytes identical and invokes no hooks', async () => {
    const c = await setup();
    const execution = heldoutExecution(c.bundle.corpus, c.bundle.preregistration, c.bundle.approval, c.bundle.corpus.rows[0].requests[0]);
    const adapter = { id: 'jev', version: '1.0.0', capabilities: async () => ({ answerKinds: ['choice'], features: ['typed-output'],
      executable: true, confidenceProfiles: [], maxOptions: 255, egress: { mode: 'none' } }), evaluate: vi.fn(async () => ({ status: 'success', reason: 'none', value: 'yes',
      uncertainty: null, actualModel: 'fixture', usage: { inputTokens: 1, outputTokens: 1, costUsd: null }, requestId: null })) };
    const evaluate = () => evaluateDecisionRuleset({ ruleset: execution.ruleset, binding: execution.binding,
      definitions: { [execution.definition.metadata.id]: execution.definition }, input: c.bundle.corpus.rows[0].input,
      runId: 'existing', invocationId: 'existing', adapters: { jev: adapter as any }, now: c.clock.now });
    const before = await evaluate();
    expect(before.spec.status).toBe('completed'); expect(before.spec.outcome).toBe('review');
    const hostile = { get bundle() { throw new Error('disabled code touched inputs'); } };
    expect(await collectHeldoutStudy(hostile as any)).toEqual({ status: 'disabled' });
    expect(JSON.stringify(await evaluate())).toBe(JSON.stringify(before));
    expect(adapter.evaluate).toHaveBeenCalledTimes(2);
  });
});

describe('held-out collector dispatch and durable accounting', () => {
  it('AC1 reserves durably before every dispatch, projects only payload, retains receipts and never refunds', async () => {
    const c = await setup();
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const events = await readHeldoutJournal(c.runDir);
      expect(events.at(-1)?.attempt.result).toBeNull();
      expect(events.at(-1)?.attempt.reservedUsdMicros).toBe(76);
      const request = JSON.parse(String(init?.body));
      expect(request.state).toEqual({ verified: {}, untrusted: { payload: c.bundle.corpus.rows[transport.mock.calls.length - 1].input.payload } });
      expect(request).not.toHaveProperty('gold'); return reply(init);
    });
    const result = await c.run(transport);
    expect(result).toMatchObject({ status: 'complete', reservedUsdMicros: 152, completedRows: 2, missingRows: [], decision: 'HOLD', source: 'injected-transport' });
    const attempts = (await readHeldoutJournal(c.runDir)).filter(e => e.attempt.result).map(e => e.attempt);
    expect(attempts).toHaveLength(2);
    expect(attempts[0].result?.receiptDigest).toMatch(/^sha256:/);
    expect(attempts[0].result?.inputTokens).toBe(20);
    expect(attempts[0].result?.providerCostUsd).toBeNull();
    expect((await scanHeldoutSpend(c.root, 'D17')).studyUsdMicros).toBe(152);
    const manifest = JSON.parse(await readFile(join(c.runDir, 'qualification.json'), 'utf8'));
    expect(manifest.mode).toBe('recorded'); expect(manifest.evidence[0]).toMatchObject({ executable: true, outcome: 'pass' });
    expect(c.host.dispose).toHaveBeenCalledOnce();
  });
  it('AC2 reserves one terminal retry, persists measurement failure and stops spending on an over-tolerance slice', async () => {
    const c = await setup(20);
    const transport = vi.fn(async () => new Response('{}', { status: 503 }));
    const result = await c.run(transport);
    expect(result).toMatchObject({ measurementFailures: ['row_0', 'row_1'], reservedUsdMicros: 304, completedRows: 0 });
    expect(transport).toHaveBeenCalledTimes(4);
    const events = await readHeldoutJournal(c.runDir);
    expect(events.filter(e => e.attempt.result).map(e => e.attempt.result?.disposition)).toEqual(['retryable', 'measurement-failure', 'retryable', 'measurement-failure']);
    expect(events[1].attempt.result?.inputTokens).toBeNull();
  });
  it('AC2 a successful retry remains a real observation with both paid attempts retained', async () => {
    const c = await setup(1); let n = 0;
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => ++n === 1 ? new Response('{}', { status: 503 }) : reply(init));
    expect(await c.run(transport)).toMatchObject({ completedRows: 1, reservedUsdMicros: 152 });
    expect((await readHeldoutJournal(c.runDir)).filter(e => e.attempt.result)).toHaveLength(2);
  });
  it.each(['model', 'usage', 'unknown-usage', 'auth', 'rejected', 'credential'])('AC3 stops immediately on %s and preserves completed rows', async kind => {
    const c = await setup(3); let n = 0;
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (++n === 1) return reply(init);
      if (kind === 'rejected') throw new Error('private transport text');
      if (kind === 'auth') return new Response('{}', { status: 401 });
      return reply(init, kind === 'model' ? { model: 'changed-model' } : kind === 'usage' ? { usage: { input_tokens: 4001, output_tokens: 0 } }
        : kind === 'unknown-usage' ? { usage: {} } : { model: 'fake-scoped-reader-value' });
    });
    const result = await c.run(transport);
    expect(result).toMatchObject({ status: 'stopped', completedRows: 1, reservedUsdMicros: 152 });
    expect(transport).toHaveBeenCalledTimes(2);
    const events = await readHeldoutJournal(c.runDir);
    expect(events[1].attempt.result?.disposition).toBe('success');
    expect(JSON.stringify(events)).not.toContain('fake-scoped-reader-value');
    expect(JSON.stringify(events)).not.toContain('private transport text');
  });
  it('AC3 reserves before budget exhaustion and counts prior runs under both hard caps', async () => {
    const c = await setup(3); c.bundle.approval.budget.calls = 2;
    const transport = fake(); expect(await c.run(transport)).toMatchObject({ status: 'stopped', reason: 'budget-exhausted', completedRows: 1, reservedUsdMicros: 76 });
    expect(transport).toHaveBeenCalledOnce();
    c.bundle.approval.runId = 'offline-02'; c.bundle.approval.budget.calls = 1000;
    c.bundle.approval.priorStudySpendUsd = 7.9996;
    await expect(c.run(transport)).rejects.toThrow('baseline-changed');
    expect(transport).toHaveBeenCalledOnce();
  });
  // Regression for an intermittent CI failure (observed under load as this exact test returning
  // `{ reason: 'served-model', completedRows: 0 }` instead of `{ reason: 'budget-exhausted',
  // completedRows: 1 }`). Root cause: `jev.ts` independently re-parsed the identical response bytes
  // twice (once for its wire-level observer, once for the main answer) under a wall-clock parse timer
  // (since removed), so one parse could fail under host contention while the other succeeded. The fix parses each response
  // body exactly once in `jev.ts` (`observeParsed`) and derives both the observer's metadata and the
  // typed answer from that single parse, so the two can no longer disagree about one response: a
  // parse failure is a failure for both, and a successful parse is identical for both. This group
  // proves the symptom cannot occur by construction (there is only one parse left to fail on), and
  // separately proves an unknown model is never treated as success or as a model mismatch.
  it('a one-time unparseable response retries clean and is never classified as served-model', async () => {
    const c = await setup(1);
    // The first body fails the single bounded parse (truncated JSON); the retry is valid.
    let calls = 0;
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => ++calls === 1
      ? new Response('{"model": "jev-1.13.0", "answers": {', { headers: { 'content-type': 'application/json' } })
      : reply(init));
    const result = await c.run(transport);
    expect(result).toMatchObject({ status: 'complete', reason: null, completedRows: 1, reservedUsdMicros: 152 });
    // Retried as a new physical dispatch (collector-level retry), not absorbed inside one jev.ts call.
    expect(transport).toHaveBeenCalledTimes(2);
    const events = (await readHeldoutJournal(c.runDir)).filter(e => e.attempt.result);
    expect(events).toHaveLength(2);
    expect(events[0].attempt.result).toMatchObject({ disposition: 'retryable', reason: 'invalid-output', inputTokens: null, outputTokens: null });
    expect(events[0].attempt.result?.reason).not.toBe('served-model');
    expect(events[1].attempt.result).toMatchObject({ disposition: 'success', reason: 'ok' });
  });
  it('a response with no model field at all is reported unknown, not success and not served-model', async () => {
    const c = await setup(1);
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => reply(init, { model: undefined }));
    const result = await c.run(transport);
    expect(result).toMatchObject({ status: 'stopped', reason: 'model-unknown', completedRows: 0, reservedUsdMicros: 76 });
    expect(transport).toHaveBeenCalledOnce();
    const events = (await readHeldoutJournal(c.runDir)).filter(e => e.attempt.result);
    expect(events).toHaveLength(1);
    expect(events[0].attempt.result).toMatchObject({ disposition: 'stop', reason: 'model-unknown', servedModel: null });
  });
  it('an approved output-token bound still stops a response over it, with the reservation retained', async () => {
    const c = await setup(1);
    c.bundle.approval.priceBound.outputTokenBound = 100;
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => reply(init, { usage: { input_tokens: 20, output_tokens: 101 } }));
    const result = await c.run(transport);
    expect(result).toMatchObject({ status: 'stopped', reason: 'output-bound', completedRows: 0, reservedUsdMicros: 76 });
    expect(transport).toHaveBeenCalledOnce();
    const events = (await readHeldoutJournal(c.runDir)).filter(e => e.attempt.result);
    expect(events).toHaveLength(1);
    expect(events[0].attempt.result).toMatchObject({ disposition: 'stop', reason: 'output-bound', outputTokens: 101 });
  });
  it('AC3 cancellation and timeout keep the stopping reservation without retry or undefined hashing', async () => {
    // `requestTimeoutMs` schedules a REAL setTimeout in the collector
    // (session-launcher's sibling, collector.ts's own per-attempt `timer`)
    // and a REAL `AbortSignal.timeout()` deadline inside the jev adapter --
    // neither is driven by the fixture's fake `now()`/`sleep()` clock, and
    // vi.useFakeTimers({toFake:['setTimeout','clearTimeout']}) (used below
    // only for the 'timeout' case) does not patch `AbortSignal.timeout`
    // either. A value of 25 left the *first* (unconditionally successful)
    // row's real dispatch -- credential resolution, endpoint
    // authorization, privacy scanning, hashing -- racing its own 25ms
    // deadline on anything but an idle host: under load this real timer
    // could fire before the first row's result was ever recorded (or even
    // before its request was dispatched at all), misclassifying a
    // successful first row as 'cancelled'/'timeout' and leaking the whole
    // run into completedRows:0/reservedUsdMicros:76 (one reservation, zero
    // completions) instead of the intended completedRows:1/152 (#3015-class
    // CI flake). Raising it to a value no real CI host should ever
    // approach for a fully mocked pipeline removes that race; the pacing
    // budget check (`pairBound` against `sessionLimitMs`) has orders of
    // magnitude of headroom at this value, so collection behaviour is
    // otherwise unchanged. Neither sub-case's *intended* cancellation
    // actually depends on this timer: 'cancel' aborts the caller's own
    // AbortController directly from the mock, and 'timeout' explicitly
    // advances the (correctly faked) setTimeout/clearTimeout pair past the
    // same threshold -- both are therefore still fully deterministic.
    const requestTimeoutMs = 5000;
    for (const kind of ['cancel', 'timeout']) {
      const c = await setup(2); const controller = new AbortController();
      if (kind === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      c.bundle.preregistration.requestTimeoutMs = requestTimeoutMs;
      let n = 0;
      const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (++n === 1) return reply(init);
        if (kind === 'cancel') controller.abort();
        if (kind === 'timeout') await vi.advanceTimersByTimeAsync(requestTimeoutMs + 1);
        return new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) reject(new Error('aborted'));
          else init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      });
      expect(await c.run(transport, { signal: controller.signal })).toMatchObject({ status: 'stopped', completedRows: 1, reservedUsdMicros: 152 });
      expect(transport).toHaveBeenCalledTimes(2);
      expect((await readHeldoutJournal(c.runDir)).at(-1)?.attempt.result?.disposition).toBe('stop');
      vi.useRealTimers();
    }
  });
  it('AC5 checkpoints before an unaffordable pair and resumes without recollecting completed requests', async () => {
    const c = await setup(2); c.bundle.preregistration.sessionLimitMs = 5000;
    // 4000ms worst-case pair, so after 1000ms pacing only the first row fits the 80% session window.
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => { await c.clock.sleep(1); return reply(init); });
    expect(await c.run(transport)).toMatchObject({ status: 'checkpoint', completedRows: 1 });
    c.bundle.approval.runId = 'offline-resume';
    const summary: any = await c.run(transport);
    expect(summary).toMatchObject({ completedRows: 2, reservedUsdMicros: 76 });
    const metadata = { sample_n: 2, uncertainty: {}, paired_baseline: {}, integrity_mode: 'locked', fresh_workspace_required: false,
      fresh_workspace_verified: false, integrity_state: 'verified', trusted_score_source: 'locked-artifact-snapshot', compromise_labels: [],
      weak_signal_reason: null, release_gate: { decision: 'HOLD' as const, reasons: ['fixture'] } };
    const score = vi.fn(async () => ({ calibrated: false, decision: 'HOLD' }));
    expect(await scoreHeldoutStudy({ run: join(heldoutRunsRoot(c.root), 'offline-resume'), trustedEvidenceDigest: summary.evidenceDigest,
      trustedApprovalDigest: heldoutDigest(c.bundle.approval), module: { prepare, score } as HeldoutStudyModule,
      moduleDigest: c.bundle.preregistration.scorerDigest, gold: c.gold, integrity: metadata, trustedIntegrityDigest: heldoutDigest(metadata) })).toMatchObject({ complete: true });
    expect(score.mock.calls[0][0].attempts).toHaveLength(2);
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('AC1 rejects concurrent studies, symlinked roots and corrupted prior journals', async () => {
    const c = await setup(1); let release!: () => void;
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => { await new Promise<void>(done => { release = done; }); return reply(init); });
    const pending = c.run(transport);
    while (!release) await new Promise(done => setTimeout(done, 5));
    await expect(c.run(fake())).rejects.toThrow('dispatch-locked'); release(); await pending;
    const eventPath = join(c.runDir, '00000001.json'); await writeFile(eventPath, '{}');
    await expect(scanHeldoutSpend(c.root, 'D17')).rejects.toThrow();
    const other = await setup(1); const target = join(other.root, 'outside'); await writeFile(target, '{}');
    await symlink(target, join(other.root, 'link'));
    await expect(scanHeldoutSpend(join(other.root, 'link'), 'D17')).rejects.toThrow();
  });
});
