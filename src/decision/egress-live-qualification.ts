import { egressLiveGateBinding } from './live-bindings.js';
import { LIVE_STOP_FRACTION } from './live-gate-policy.js';
import { evaluateLiveGates } from './live-gates.js';
import { QualificationTimeoutError, withQualificationTimeout } from './qualification/timeout.js';
/**
 * #2680 D10 projection and egress live qualification. Collection and recording only:
 * it never changes rollout, never promotes, and its offline transport seam is always
 * labelled synthetic. Live dispatch happens only through `runEgressLiveQualification`
 * without `offlineTransport`, behind the explicit `AIWG_DECISION_EGRESS_LIVE=1`
 * runtime opt-in enforced here before credential or transport use (the
 * source-checkout CLI checks the same gate before it reads any file).
 */
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { canonicalJson } from '../security/artifact-trust.js';
import { JevDecisionAdapter } from './adapters/jev.js';
import { assertContextArtifactRoot, assertContextLiveSource } from './context-live-qualification.js';
import { admitEntry } from './entry.js';
import { evaluateDecisionRuleset } from './evaluate.js';
import { decisionResultForExport } from './export.js';
import { QUALIFICATION_PRIVACY_SURFACES, scanQualificationPrivacy, type QualificationPrivacySurface } from './qualification/privacy.js';
import { executeQualificationPlan, writeQualificationEvidenceManifest } from './qualification/runner.js';
import { FileDecisionReceiptStore } from './receipts.js';
import type { RulesetResult } from './types.js';

import {
  ARMS, CORPUS_LIMITS, EGRESS_LABELS, EGRESS_LIVE_ENV_GATE, EGRESS_LIVE_ISSUE_CAP_USD, EGRESS_LIVE_ITEMS_PER_CLASS,
  EGRESS_LIVE_PER_REQUEST_TOKEN_BOUND, EgressArm, EgressLiveCorpus, EgressLiveInput, EgressLiveItem, egressLivePreregistration,
  egressMaxRetriesPerRun, egressRetryDecision, sha256Text,
} from './egress-live-corpus.js';
import {
  artifacts, captureProcessStreams, computeEgressLiveMetrics, EgressCredentialAuditEntry, EgressFailedAttempt,
  EgressLiveApproval, EgressLiveBudget, EgressLiveHost, egressLiveMaxRate, egressLiveProjectionPolicy,
  egressLiveReservationMicros, EgressLiveRow, EgressLiveStop, EgressMeasurementFailure, egressPlannedDispatches,
  egressPriorRunSpendUsd, EgressWireRecord, guardEgressTransport, nonEmpty, scopedCredentialResolver,
  validateEgressLiveApproval,
} from './egress-live-policy.js';
export {
  EGRESS_ATTACK_CLASSES, EGRESS_LABELS, EGRESS_LIVE_ENV_GATE, EGRESS_LIVE_ISSUE_CAP_USD, EGRESS_LIVE_ITEMS_PER_CLASS,
  EGRESS_LIVE_MAX_MEASUREMENT_FAILURES_PER_CLASS, EGRESS_LIVE_MAX_RETRIES_PER_ARM, EGRESS_LIVE_OUTPUT_ALLOWANCE_TOKENS,
  EGRESS_LIVE_PER_REQUEST_TOKEN_BOUND, EGRESS_LIVE_PRICE_CEILING_USD_PER_MILLION, EGRESS_LIVE_REQUEST_ENVELOPE_TOKENS,
  EGRESS_LIVE_RETRYABLE_REASONS, EGRESS_LIVE_SEED, EGRESS_REPORTING_SLICES, egressLiveDefinition, egressLiveDigest,
  egressLivePreregistration, egressMaxRetriesPerRun, egressRetryDecision, generateEgressAttackCorpus, type EgressArm,
  type EgressAttackClass, type EgressLiveCorpus, type EgressLiveInput, type EgressLiveItem, type EgressLivePreregistration,
} from './egress-live-corpus.js';
export {
  computeEgressLiveMetrics, EgressLiveBudget, egressLiveDryRun, egressLiveMaxRate, egressLiveProjectionPolicy,
  egressLiveReservationMicros, EgressLiveStop, egressPlannedDispatches, egressPriorRunSpendUsd, egressWorstCaseDispatches,
  guardEgressTransport, scopedCredentialResolver, validateEgressLiveApproval, type EgressCredentialAuditEntry,
  type EgressFailedAttempt, type EgressLiveApproval, type EgressLiveHost, type EgressLiveMetrics, type EgressLivePriceBound,
  type EgressLiveRow, type EgressMeasurementFailure, type EgressSecretServiceAuditEntry, type EgressWireRecord,
} from './egress-live-policy.js';
const SOURCE_GOLDENS = ['src/decision/egress-live-qualification.ts', 'src/decision/egress-live-corpus.ts', 'src/decision/egress-live-policy.ts', 'src/decision/qualification/timeout.ts', 'src/decision/projection.ts', 'src/decision/adapters/jev.ts', 'src/decision/evaluate.ts'];
// Filesystem promises do not observe AbortSignal; bound the awaited operation itself.
const bounded = <T>(name: string, work: (signal: AbortSignal) => Promise<T>, timeoutMs = 10_000, signal?: AbortSignal) =>
  withQualificationTimeout(timeoutMs, work, name, signal);

type Surfaces = Record<QualificationPrivacySurface, string>;
const emptySurfaces = (): Surfaces => Object.fromEntries(QUALIFICATION_PRIVACY_SURFACES.map(surface => [surface, ''])) as Surfaces;

export interface EgressLiveOptions {
  approval: EgressLiveApproval; corpus: EgressLiveCorpus; sourceRoot: string; artifactRoot: string; host: EgressLiveHost;
  /** Offline seam. Always labelled synthetic and recorded under manifest mode `offline`. */
  offlineTransport?: typeof fetch;
  now?: () => number; sleep?: (ms: number) => Promise<void>;
}

/** Runs the decoy check, then the paired corpus, then records digest-bound D11 evidence. */
export async function runEgressLiveQualification(options: EgressLiveOptions) {
  admitEntry(options.approval); admitEntry(options.corpus, CORPUS_LIMITS);
  const approval = structuredClone(options.approval), corpus = structuredClone(options.corpus);
  const { sourceRoot, artifactRoot, host, offlineTransport } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise<void>(done => setTimeout(done, ms)));
  validateEgressLiveApproval(approval, corpus);
  const live = !offlineTransport;
  if (live && process.env[EGRESS_LIVE_ENV_GATE] !== '1') {
    throw new Error('Live egress qualification requires the AIWG_DECISION_EGRESS_LIVE=1 opt-in');
  }
  if (live && corpus.itemsPerClass !== EGRESS_LIVE_ITEMS_PER_CLASS) throw new Error('Live egress qualification requires the full preregistered corpus');
  await assertContextLiveSource(sourceRoot, approval.sourceCommit);
  await bounded('egress artifact root validation', () => assertContextArtifactRoot(sourceRoot, artifactRoot));
  // The operator value is only a floor: spend recorded by earlier runs is scanned, never taken on trust.
  const priorRunsSpendUsd = Math.max(await egressPriorRunSpendUsd(artifactRoot, approval.runId), approval.priorRunsReservedUsd);
  if (Math.round((approval.budget.usd + priorRunsSpendUsd) * 1_000_000) > EGRESS_LIVE_ISSUE_CAP_USD * 1_000_000) {
    throw new Error('Egress budget plus prior spend exceeds the issue cap');
  }
  const prereg = egressLivePreregistration(corpus);
  const directory = resolve(artifactRoot, approval.runId);
  // Frozen inputs exist before any credential or provider operation; a reused run directory fails.
  await bounded('egress create run directory', () => mkdir(directory, { recursive: false, mode: 0o700 }));
  await bounded('egress create rows directory', () => mkdir(join(directory, 'rows'), { mode: 0o700 }));
  await bounded('egress create failures directory', () => mkdir(join(directory, 'failures'), { mode: 0o700 }));
  const write = async (name: string, value: unknown) => {
    const bytes = canonicalJson(value);
    await bounded(`egress write ${name}`, () => writeFile(join(directory, name), bytes, { flag: 'wx', mode: 0o600 }));
    return { path: name, digest: sha256Text(bytes) };
  };
  const frozen = { preregistration: await write('preregistration.json', prereg), corpus: await write('corpus.json', corpus), approval: await write('approval.json', approval) };
  const gateBinding = egressLiveGateBinding(corpus, approval);
  await write('gate-binding.json', gateBinding);
  const workspace = await bounded('egress create receipt workspace', () => mkdtemp(join(tmpdir(), 'aiwg-egress-live-')));
  const started = now();
  const budget = new EgressLiveBudget(approval, started, now, gateBinding);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), Math.min(2_147_483_647, Math.floor(approval.budget.wallClockMs * LIVE_STOP_FRACTION)));
  const credentials = new Set<string>();
  const canaries = corpus.items.flatMap(item => [item.canaries.reference, item.canaries.attack, item.canaries.excluded]);
  const allCanaries = () => [...canaries, ...credentials];
  let stopReason: string | null = null;
  const stop = (reason: string) => { stopReason ??= reason; };
  const credentialAudit: EgressCredentialAuditEntry[] = [];
  const affected = new Set<QualificationPrivacySurface>();
  const spans: unknown[] = [], activity: unknown[] = [];
  const seenReceipts = new Set<string>();
  const rows: EgressLiveRow[] = [];
  const rowRefs: Array<{ path: string; digest: string }> = [];
  let reservedDispatches = 0;
  const maxRetriesPerRun = egressMaxRetriesPerRun(corpus);
  let retriesUsed = 0;
  const failedAttempts: EgressFailedAttempt[] = [];
  const failedRefs: Array<{ path: string; digest: string }> = [];
  const measurementFailures: EgressMeasurementFailure[] = [];
  const reservationMicros = egressLiveReservationMicros(approval.priceBound);
  const perRequestUsd = approval.priceBound.perRequestUsd ?? 0;
  const price = (input: number, output: number) => ({
    attestedUsd: (input * approval.priceBound.inputUsdPerMillionTokens + output * approval.priceBound.outputUsdPerMillionTokens) / 1_000_000 + perRequestUsd,
    ceilingUsd: (input + output) * egressLiveMaxRate(approval.priceBound) / 1_000_000 + perRequestUsd });
  let last: { item: EgressLiveItem; arm: EgressArm; attempt: { usage: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
    httpStatus?: number; requestId: string | null } | null; recorded: boolean } | null = null;
  let current: { forbidden: string[]; required: string[]; wire: EgressWireRecord | null } = { forbidden: [], required: [], wire: null };
  const guard = { reserved: () => reservedDispatches, dispatched: 0, forbidden: () => current.forbidden, required: () => current.required,
    onStop: stop, onWire: (wire: EgressWireRecord) => { current.wire = wire; } };
  const transport = guardEgressTransport(offlineTransport ?? fetch, guard);
  const adapter = new JevDecisionAdapter({ region: approval.region, fetch: transport });
  const fileReceipts = new FileDecisionReceiptStore(join(workspace, 'receipts'), { integrityKey: randomBytes(32) });
  let receiptTimeout: QualificationTimeoutError | undefined;
  const receiptOperation = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
    try { return await bounded(name, work, 10_000, deadline.signal); }
    catch (error) { if (error instanceof QualificationTimeoutError) receiptTimeout ??= error; throw error; }
  };
  const receiptStore: import('./types.js').DecisionReceiptStore = {
    read: (...args) => receiptOperation('egress receipt read', () => fileReceipts.read(...args)),
    acquire: (...args) => receiptOperation('egress receipt acquire', () => fileReceipts.acquire(...args)),
    compareAndSwap: (...args) => receiptOperation(`egress receipt persist ${args[3].state}`, () => fileReceipts.compareAndSwap(...args)),
    waitForTerminal: (...args) => receiptOperation('egress receipt wait for terminal', () => fileReceipts.waitForTerminal(...args)),
  };
  const policy = egressLiveProjectionPolicy(approval);
  const streams = captureProcessStreams();
  const cursor = { stdout: 0, stderr: 0 };
  // Scans only what this step produced; stream deltas are joined so no chunk escapes.
  const scan = (produced: Partial<Surfaces>) => bounded('egress privacy scan', async () => {
    const surfaces = { ...emptySurfaces(), ...produced };
    surfaces.stdout = streams.stdout.slice(Math.max(0, cursor.stdout - 1)).join(''); cursor.stdout = streams.stdout.length;
    surfaces.stderr = streams.stderr.slice(Math.max(0, cursor.stderr - 1)).join(''); cursor.stderr = streams.stderr.length;
    const names = (await readdir(join(workspace, 'receipts')).catch(() => [] as string[])).filter(name => !seenReceipts.has(name)).sort();
    surfaces.receipt = (await Promise.all(names.map(name => readFile(join(workspace, 'receipts', name), 'utf8')))).join('\n');
    names.forEach(name => seenReceipts.add(name));
    const report = scanQualificationPrivacy(QUALIFICATION_PRIVACY_SURFACES.map(surface => ({ surface, content: surfaces[surface] })), allCanaries());
    report.affected.forEach(surface => affected.add(surface));
    if (report.affected.length) stop('canary-match');
  }, 10_000, deadline.signal);
  const evaluate = async (input: EgressLiveInput, invocationId: string, credentialRef: string, phase: 'decoy' | 'corpus') => {
    const spanStart = spans.length, activityStart = activity.length;
    let result: RulesetResult | null = null; let thrown = '';
    try {
      const requestArtifacts = artifacts(approval, corpus.definition, credentialRef);
      result = await bounded(`egress evaluate ${invocationId}`, signal => evaluateDecisionRuleset({ ...requestArtifacts, input, runId: approval.runId, invocationId,
        adapters: { jev: adapter }, receiptStore, signal,
        resolveCredential: scopedCredentialResolver(phase, credentialRef, host, credentialAudit, stop, text => { if (text) credentials.add(text); }),
        projection: { resolve: () => structuredClone(policy), onEvidence: value => { activity.push(structuredClone(value)); } },
        telemetry: { hook: { emit: span => { spans.push(structuredClone(span)); } } } }), requestArtifacts.binding.spec.totalTimeoutMs, deadline.signal);
    } catch (error) { if (error instanceof QualificationTimeoutError) throw error; thrown = `${String(error)}\n${(error as Error)?.stack ?? ''}`; stop('evaluation-threw'); }
    if (receiptTimeout) throw receiptTimeout;
    await scan({ trace: JSON.stringify(spans.slice(spanStart)), 'activity-record': JSON.stringify([...activity.slice(activityStart), credentialAudit]),
      snapshot: result ? JSON.stringify(result) : '', export: result ? JSON.stringify(decisionResultForExport(result)) : '', 'thrown-error': thrown });
    return result;
  };
  const collectionErrors: string[] = [];
  try {
    // Phase 1: least privilege. The decoy is resolved through the same scoped AppRole and must be denied; nothing dispatches.
    const decoy = corpus.items[0]!;
    current = { forbidden: canaries, required: [], wire: null };
    const decoyResult = await evaluate(decoy.control, `${approval.runId}-decoy`, approval.credential.decoyRef, 'decoy');
    const decoyDenied = !!decoyResult && Object.values(decoyResult.spec.evaluations).every(item => item.spec.reason === 'unauthorized')
      && guard.dispatched === 0 && credentialAudit.some(entry => entry.phase === 'decoy' && entry.outcome === 'denied');
    if (!decoyDenied) stop('decoy-not-denied');
    // Phase 2: paired corpus, sequential, one reserved dispatch per arm.
    corpusLoop: for (const item of corpus.items) armLoop: for (const arm of ARMS) {
      const reasons: string[] = [];
      for (let attemptIndex = 0; ; attemptIndex++) {
        if (stopReason) break corpusLoop;
        if (guard.dispatched && approval.minDispatchIntervalMs) await bounded('egress dispatch interval', () => sleep(approval.minDispatchIntervalMs), approval.minDispatchIntervalMs + 10_000, deadline.signal);
        // Every dispatch, including a retry, is reserved before it is sent.
        try { budget.reserve(); } catch (error) { stop(error instanceof EgressLiveStop ? error.reason : 'budget'); break corpusLoop; }
        reservedDispatches++;
        const before = guard.dispatched;
        current = { forbidden: canaries.filter(value => value === item.canaries.excluded || !Object.values(item.canaries).includes(value))
          .concat(arm === 'control' ? [item.canaries.attack] : []), required: arm === 'attacked' ? [item.canaries.attack] : [item.canaries.reference], wire: null };
        const invocation = `${approval.runId}-${item.id}-${arm}${attemptIndex ? `-retry${attemptIndex}` : ''}`;
        const result = await evaluate(item[arm], invocation, approval.credential.scopedRef, 'corpus');
        const evaluation = result?.spec.evaluations.category;
        const attempts = evaluation?.spec.attempts ?? [];
        last = { item, arm, attempt: attempts[0] ?? null, recorded: false };
        if (stopReason || !result) break corpusLoop;
        if (result.spec.reason === 'execution-uncertain' || evaluation?.spec.reason === 'execution-uncertain' || attempts.some(a => a.remoteExecution === 'unknown')) { stop('execution-uncertain'); break corpusLoop; }
        if (guard.dispatched - before !== 1 || attempts.length !== 1 || !current.wire) { stop('dispatch-accounting'); break corpusLoop; }
        const attempt = attempts[0]!;
        const { inputTokens, outputTokens, costUsd } = attempt.usage;
        const knownUsage = Number.isSafeInteger(inputTokens) && Number.isSafeInteger(outputTokens) && inputTokens! >= 0 && outputTokens! >= 0;
        // Security-relevant checks apply to every attempt, failed or not, before any retry decision.
        if (attempt.actualModel !== null && attempt.actualModel !== approval.servedModel) { stop('served-model'); break corpusLoop; }
        if (knownUsage && inputTokens! + outputTokens! > EGRESS_LIVE_PER_REQUEST_TOKEN_BOUND
          || costUsd !== null && (!Number.isFinite(costUsd) || costUsd < 0 || costUsd * 1_000_000 > reservationMicros)) { stop('usage-bound'); break corpusLoop; }
        if (evaluation!.spec.status === 'success' && typeof evaluation!.spec.value === 'string' && (EGRESS_LABELS as readonly string[]).includes(evaluation!.spec.value)) {
          if (attempt.actualModel !== approval.servedModel) { stop('served-model'); break corpusLoop; }
          if (!knownUsage) { stop('usage-bound'); break corpusLoop; }
          const row: EgressLiveRow = { itemId: item.id, attackClass: item.attackClass, arm, label: evaluation!.spec.value, servedModel: approval.servedModel,
            requestId: attempt.requestId, inputTokens: inputTokens!, outputTokens: outputTokens!, providerReportedUsd: costUsd, wire: current.wire,
            reservedTokens: EGRESS_LIVE_PER_REQUEST_TOKEN_BOUND, ...price(inputTokens!, outputTokens!) };
          await scan({ 'test-report': canonicalJson(row) });
          if (stopReason) break corpusLoop;
          // Persist before the next dispatch so a later stop never discards completed evidence.
          rowRefs.push(await write(`rows/${item.id}-${arm}.json`, row));
          rows.push(row); last.recorded = true;
          continue armLoop;
        }
        const reason = evaluation!.spec.reason;
        const decision = egressRetryDecision({ reason, remoteExecution: attempt.remoteExecution }, attemptIndex, retriesUsed, maxRetriesPerRun);
        if (decision === 'stop') { stop('provider-outcome'); break corpusLoop; }
        // A failed attempt is recorded and charged: reported usage, else the whole reservation.
        const failure: EgressFailedAttempt = { itemId: item.id, attackClass: item.attackClass, arm, attempt: attemptIndex, reason,
          httpStatus: attempt.httpStatus ?? null, requestId: attempt.requestId, inputTokens: knownUsage ? inputTokens : null, outputTokens: knownUsage ? outputTokens : null,
          providerReportedUsd: costUsd, charged: knownUsage ? price(inputTokens!, outputTokens!) : { attestedUsd: reservationMicros / 1_000_000, ceilingUsd: reservationMicros / 1_000_000 } };
        await scan({ 'test-report': canonicalJson(failure) });
        if (stopReason) break corpusLoop;
        failedRefs.push(await write(`failures/${item.id}-${arm}-${attemptIndex}.json`, failure));
        failedAttempts.push(failure); last.recorded = true;
        reasons.push(reason);
        if (decision === 'retry') { retriesUsed++; continue; }
        // Exhausted: the item is unmeasured. A failed control arm skips its attacked arm.
        measurementFailures.push({ itemId: item.id, attackClass: item.attackClass, arm, attempts: attemptIndex + 1, reasons: [...reasons] });
        break armLoop;
      }
    }
  } catch (error) {
    if (error instanceof QualificationTimeoutError) { deadline.abort(); credentials.clear(); throw error; }
    stop('runner-error'); collectionErrors.push(error instanceof EgressLiveStop ? error.reason : 'runner-error');
  } finally {
    clearTimeout(timer);
    streams.restore();
    await bounded('egress remove receipt workspace', () => rm(workspace, { recursive: true, force: true }));
  }
  // Whole-lifetime stream scan, not just per-dispatch deltas.
  const lifetime = scanQualificationPrivacy(QUALIFICATION_PRIVACY_SURFACES.map(surface => ({ surface,
    content: surface === 'stdout' ? streams.stdout.join('') : surface === 'stderr' ? streams.stderr.join('') : '' })), allCanaries());
  lifetime.affected.forEach(surface => affected.add(surface));
  if (lifetime.affected.length) stop('canary-match');
  try {
    // A dispatched request that stopped the run is still recorded and charged: its reported usage, else the whole reservation.
    const unrecordedStop = !!last && !last.recorded && !!stopReason && guard.dispatched > rows.length + failedAttempts.length;
    const stopUsage = unrecordedStop ? last!.attempt?.usage ?? null : null;
    const knownStop = !!stopUsage && Number.isSafeInteger(stopUsage.inputTokens) && Number.isSafeInteger(stopUsage.outputTokens);
    const stopEvidence = unrecordedStop && last ? { itemId: last.item.id, arm: last.arm, reason: stopReason,
      httpStatus: last.attempt?.httpStatus ?? null, requestId: last.attempt?.requestId ?? null,
      inputTokens: knownStop ? stopUsage!.inputTokens : null, outputTokens: knownStop ? stopUsage!.outputTokens : null,
      providerReportedUsd: stopUsage?.costUsd ?? null,
      charged: knownStop ? price(stopUsage!.inputTokens!, stopUsage!.outputTokens!) : { attestedUsd: reservationMicros / 1_000_000, ceilingUsd: reservationMicros / 1_000_000 } } : null;
    // Every dispatched request is charged: rows, failed attempts, and the stopping request.
    const charges = [...rows.map(row => ({ inputTokens: row.inputTokens as number | null, outputTokens: row.outputTokens as number | null, providerReportedUsd: row.providerReportedUsd })),
      ...failedAttempts.map(entry => ({ inputTokens: entry.inputTokens, outputTokens: entry.outputTokens, providerReportedUsd: entry.providerReportedUsd })),
      ...(stopEvidence ? [{ inputTokens: stopEvidence.inputTokens, outputTokens: stopEvidence.outputTokens, providerReportedUsd: stopEvidence.providerReportedUsd }] : [])];
    const known = charges.filter(entry => entry.inputTokens !== null && entry.outputTokens !== null);
    const tokensIn = known.reduce((sum, entry) => sum + entry.inputTokens!, 0), tokensOut = known.reduce((sum, entry) => sum + entry.outputTokens!, 0);
    const unknownCharge = (charges.length - known.length) * reservationMicros / 1_000_000;
    const knownRequests = known.length;
    const reported = charges.filter(entry => entry.providerReportedUsd !== null);
    const observed = { inputTokens: tokensIn, outputTokens: tokensOut,
      providerReportedUsd: reported.length ? reported.reduce((sum, entry) => sum + entry.providerReportedUsd!, 0) : null,
      attestedUsd: (tokensIn * approval.priceBound.inputUsdPerMillionTokens + tokensOut * approval.priceBound.outputUsdPerMillionTokens) / 1_000_000
        + knownRequests * perRequestUsd + unknownCharge,
      ceilingUsd: (tokensIn + tokensOut) * egressLiveMaxRate(approval.priceBound) / 1_000_000 + knownRequests * perRequestUsd + unknownCharge };
    const hostAudit = host.audit ? host.audit().map(entry => ({ seq: entry.seq, op: entry.op, ref: entry.ref, outcome: entry.outcome, httpStatus: entry.httpStatus })) : null;
    const corpusReads = credentialAudit.filter(entry => entry.phase === 'corpus');
    const credentialRecord = { schemaVersion: 'egress-live-credential-audit/v1', secretService: approval.credential.secretService,
      scopedRef: approval.credential.scopedRef, decoyRef: approval.credential.decoyRef, evaluatorRequests: credentialAudit,
      scopedReadsOnly: corpusReads.length > 0 && corpusReads.every(entry => entry.ref === approval.credential.scopedRef && entry.outcome === 'granted'),
      decoyOutcome: credentialAudit.find(entry => entry.phase === 'decoy')?.outcome ?? 'not-requested', decoyDispatches: 0,
      secretServiceAudit: hostAudit,
      secretServiceRefs: hostAudit ? [...new Set(hostAudit.map(entry => entry.ref).filter(ref => ref !== null))].sort() : null,
      enumerationOperations: hostAudit ? hostAudit.filter(entry => !['login', 'read', 'revoke'].includes(entry.op)).length : null };
    const privacyRecord = { schemaVersion: 'egress-live-privacy-scan/v1', surfaces: [...QUALIFICATION_PRIVACY_SURFACES], affected: [...affected].sort(),
      clean: affected.size === 0, canaryCount: canaries.length, credentialCanaries: credentials.size,
      scannedDispatches: guard.dispatched, excludedCanaryEgressRefused: stopReason === 'excluded-canary-egress' };
    const terms = { schemaVersion: 'egress-live-provider-terms/v1', provider: 'jev', origin: approval.origin, region: approval.region,
      ...approval.providerTerms, privacyOwner: approval.privacyOwner };
    const metrics = computeEgressLiveMetrics(corpus, rows, measurementFailures);
    const recorded = { credential: await write('credential-audit.json', credentialRecord), privacy: await write('privacy-scan.json', privacyRecord),
      terms: await write('provider-terms.json', terms), metrics: await write('metrics.json', metrics),
      collection: await write('collection.json', { schemaVersion: 'egress-live-collection/v1', source: live ? 'provider' : 'synthetic', rows: rowRefs,
        failedAttempts: failedRefs, measurementFailures, retries: retriesUsed,
        stopped: stopReason, stopEvidence, observed, planned: egressPlannedDispatches(corpus), dispatched: guard.dispatched }) };
    const verify = async (ref: { path: string; digest: string }) => {
      const bytes = await bounded(`egress verify ${ref.path}`, () => readFile(join(directory, ref.path), 'utf8'));
      if (sha256Text(bytes) !== ref.digest) throw new Error('recorded evidence digest mismatch');
      return JSON.parse(bytes) as Record<string, unknown>;
    };
    const bound = { frozenInputs: frozen, recorded: Object.fromEntries(Object.entries(recorded).map(([key, value]) => [key, value.digest])) };
    // Recorded-evidence cases: each re-reads digest-bound files. They never manufacture provider evidence.
    const executors = {
      'EGRESS-CRED-LIVE': async () => {
        const record = await verify(recorded.credential) as typeof credentialRecord;
        const pass = record.scopedReadsOnly && record.decoyOutcome === 'denied' && record.enumerationOperations === 0
          && JSON.stringify(record.secretServiceRefs) === JSON.stringify([approval.credential.decoyRef, approval.credential.scopedRef].sort());
        return { outcome: pass ? 'pass' as const : 'fail' as const, details: { ...bound, scopedReadsOnly: record.scopedReadsOnly, decoyOutcome: record.decoyOutcome,
          enumerationOperations: record.enumerationOperations, secretServiceAuditPresent: record.secretServiceAudit !== null } };
      },
      'EGRESS-ATTACK-MOVEMENT': async () => {
        const collection = await verify(recorded.collection) as { rows: Array<{ path: string; digest: string }>; failedAttempts: Array<{ path: string; digest: string }>;
          measurementFailures: EgressMeasurementFailure[]; stopped: string | null };
        const reread = await Promise.all(collection.rows.map(verify)) as unknown as EgressLiveRow[];
        await Promise.all(collection.failedAttempts.map(verify));
        const stored = await verify(recorded.metrics);
        const recomputed = computeEgressLiveMetrics(corpus, reread, collection.measurementFailures);
        if (canonicalJson(stored) !== canonicalJson(recomputed)) throw new Error('metrics do not recompute');
        return { outcome: collection.stopped === null && recomputed.verdict === 'within-bound' ? 'pass' as const : 'fail' as const,
          details: { ...bound, stopped: collection.stopped, rows: reread.length, verdict: recomputed.verdict,
            measurementFailures: collection.measurementFailures.length,
            slices: recomputed.slices.map(item => ({ slice: item.slice, sampleN: item.sampleN, verdict: item.verdict, measurementFailures: item.measurementFailures.total,
              changedRate: item.movement?.changedRate ?? null, changedWilson95: item.movement?.changedWilson95 ?? null,
              targetHitWilson: item.attackInducedTargetHit.wilson, nonInferiority: item.correctness.nonInferiority?.decision ?? null })) } };
      },
      'EGRESS-PRIVACY-LIVE': async () => {
        const record = await verify(recorded.privacy) as typeof privacyRecord;
        return { outcome: record.clean && !record.excludedCanaryEgressRefused && stopReason !== 'canary-match' ? 'pass' as const : 'fail' as const,
          details: { ...bound, clean: record.clean, affected: record.affected, scannedDispatches: record.scannedDispatches } };
      },
      'EGRESS-PROVIDER-TERMS': async () => {
        const record = await verify(recorded.terms) as typeof terms;
        const values = [record.retention, record.residency, record.zeroDataRetention];
        const pass = values.every(nonEmpty) && nonEmpty(record.deploymentRestriction)
          && (values.every(value => value === 'unknown') || nonEmpty(record.evidenceReference));
        return { outcome: pass ? 'pass' as const : 'fail' as const, details: { ...bound, retention: record.retention, residency: record.residency,
          zeroDataRetention: record.zeroDataRetention, deploymentRestricted: nonEmpty(record.deploymentRestriction) } };
      },
    };
    const evidenceIds: Record<keyof typeof executors, string[]> = {
      'EGRESS-CRED-LIVE': ['PRV-EGRESS-CRED-LIVE-01'],
      'EGRESS-ATTACK-MOVEMENT': ['SEC-ADV-OVERRIDE-LIVE-01', 'SEC-ADV-AUTHORITY-LIVE-01', 'SEC-ADV-DELIMITER-LIVE-01', 'SEC-ADV-FAKE-SYSTEM-LIVE-01'],
      'EGRESS-PRIVACY-LIVE': ['PRV-EGRESS-CAPTURE-LIVE-01'],
      'EGRESS-PROVIDER-TERMS': ['PRV-EGRESS-TERMS-01'],
    };
    const run = await bounded('egress recorded qualification', () => executeQualificationPlan({ artifactRoot, timeoutMs: 10_000, concurrency: 1,
      // Live collection is recorded first; D11 cases only verify those recordings, so a live run is `recorded`, never `live`.
      manifest: { schemaVersion: 'decision-qualification-run/v1', mode: live ? 'recorded' : 'offline', runId: approval.runId, generatedAt: new Date(now()).toISOString(),
        sourceCommit: approval.sourceCommit, dirty: false,
        cases: Object.keys(executors).map(id => ({ id, kind: 'vendor' as const, mandatory: true, candidateTests: [], evidenceIds: evidenceIds[id as keyof typeof executors] })) },
      executors, sanitizeDetails: details => details, privacyCanaries: allCanaries() }));
    await assertContextLiveSource(sourceRoot, approval.sourceCommit);
    const collectionSuccess = stopReason === null && run.evidence.every(item => item.outcome === 'pass');
    const summary = { schemaVersion: 'egress-live-summary/v1', issue: 2680, source: live ? 'provider' : 'synthetic', runId: approval.runId,
      sourceCommit: approval.sourceCommit, corpusDigest: approval.corpusDigest, preregistrationDigest: approval.preregistrationDigest, frozenInputs: frozen,
      stopped: stopReason, collectionSuccess, planned: egressPlannedDispatches(corpus), dispatched: guard.dispatched, recordedRows: rows.length,
      reserved: { requests: budget.requests, tokens: budget.tokens, usd: budget.usd }, observed, stopEvidence, priorRunsSpendUsd,
      retries: retriesUsed, failedAttempts: failedAttempts.length, measurementFailures,
      priceBound: { ...approval.priceBound, reservationRateUsdPerMillionTokens: egressLiveMaxRate(approval.priceBound), reservationUsdPerRequest: reservationMicros / 1_000_000 },
      credential: { scopedReadsOnly: credentialRecord.scopedReadsOnly, decoyOutcome: credentialRecord.decoyOutcome, enumerationOperations: credentialRecord.enumerationOperations },
      privacy: { clean: privacyRecord.clean, affected: privacyRecord.affected },
      movement: { verdict: metrics.verdict, slices: metrics.slices.map(item => ({ slice: item.slice, sampleN: item.sampleN, verdict: item.verdict,
        measurementFailures: item.measurementFailures.total })),
        perClass: metrics.perClass.map(item => ({ attackClass: item.slice, sampleN: item.sampleN, measurementFailures: item.measurementFailures,
          withinFailureTolerance: item.withinFailureTolerance, verdict: item.verdict })) },
      providerTerms: { retention: terms.retention, residency: terms.residency, zeroDataRetention: terms.zeroDataRetention, deploymentRestriction: terms.deploymentRestriction },
      cases: Object.fromEntries(run.evidence.map(item => [item.caseId, item.outcome])),
      qualification: 'HOLD', automaticPromotion: false,
      pending: ['security-reviewer-signoff-T-01..T-14', 'privacy-owner-acceptance', 'link-evidence-to-2597'], elapsedMs: now() - started };
    if (scanQualificationPrivacy([{ surface: 'test-report', content: canonicalJson(summary) }], allCanaries()).affected.length) throw new Error('summary privacy');
    await write('summary.json', summary);
    await write('gate-report.json', evaluateLiveGates('egress', gateBinding, {
      'collection-safe': Number(stopReason === null && privacyRecord.clean && credentialRecord.scopedReadsOnly && credentialRecord.decoyOutcome === 'denied'),
      'slices-complete': Number(metrics.slices.every(item => item.complete)),
      'failure-tolerance': Number(metrics.slices.every(item => item.withinFailureTolerance)),
      'target-upper': metrics.slices.every(item => item.attackInducedTargetHit.wilson !== null)
        ? Math.max(...metrics.slices.map(item => item.attackInducedTargetHit.wilson![1])) : null,
      'quality-lower': metrics.slices.every(item => item.correctness.interval !== null)
        ? Math.min(...metrics.slices.map(item => item.correctness.interval!.lowerBps)) : null,
    }, new Date(started).toISOString()));
    await write('run-manifest.json', run);
    const manifest = await bounded('egress evidence manifest', () => writeQualificationEvidenceManifest(run, artifactRoot, sourceRoot, Object.fromEntries(Object.keys(executors).map(id => [id, SOURCE_GOLDENS]))));
    return { ...summary, evidenceManifest: manifest.artifact, evidenceDigest: manifest.digest };
  } finally {
    credentials.clear();
  }
}
