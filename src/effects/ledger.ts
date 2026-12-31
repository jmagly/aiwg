import { auditOperationSignal } from './key-source-operation.js';
import { readCaptureIdentity } from '../policy/authorization-prepare-context.js';
import { markSourceRecorded } from './key-source-cleanup.js';
import { recheckGrantCommit, recheckGrantCommitNow } from './authorization-commit-check.js';
import { repairPending } from './pending-repair.js';
import { receiptRecordedAt, assertRecordClock } from './receipt-clock.js';
/**
 * The effect ledger: intent, outcome, reconcile and lookup over per-writer
 * signed segments, with exclusive-create index files for cross-writer
 * idempotency (first writer wins).
 *
 * The ledger proves what AIWG recorded; it never authorizes or replays an
 * effect. A missing entry is not evidence that the effect did not happen.
 *
 * @see docs/contracts/effect-ledger.v1.md
 * @see docs/architecture/adr-effect-ledger.md
 */

import { assertGrantSigningAuthority } from './authorization-trust.js';
import { canonicalJson } from '../security/artifact-trust.js';
import { gitRefCheckpointSink, type CheckpointSink } from './checkpoint-sinks.js';
import { conflictError, EffectLedgerError, integrityError, usageError, type EffectExitCode } from './errors.js';
import {
  assertEffectId,
  assertEffectScope,
  assertPayloadDigest,
  assertWriterId,
  effectId as deriveEffectId,
  defaultDerivationFor,
} from './identity.js';
import { activeKey, assertKeyring, rotateKeyring } from './keyring.js';
import { ensureKeyring, requireKeyring, assertSigningKeyActive, assertSigningState } from './signing-state.js';
import { LedgerSigningKey, type LedgerKeyProvider, type LedgerSigner, type LedgerSignerProvider } from './keys.js';
import { lineFailures, readKeyring, readWriterSegment, segmentHead } from './reader.js';
import { receiptFromEntry, receiptFromLine, signSegmentLine, statementFor, type DecodedLine } from './records.js';
import { assertEffectSchema } from './schema.js';
import {
  appendSegmentLine,
  claimIndex,
  clearPending,
  ensureLedgerDirectories,
  indexName,
  loadIndexKey,
  readIndexEntry,
  replaceFile,
  resolveLedgerPaths,
  withLedgerLock,
  writePending,
  type IndexEntry,
  type IndexRole,
  type LedgerPaths,
} from './store.js';
import { createVerifierRegistry, runVerifier, type RunVerifierOptions } from './verifiers/registry.js';
import type { EffectVerifierEvidence, EffectVerifierExpectation, EffectVerifierRegistry } from './verifiers/types.js';
import {
  INDEX_SCHEMA_VERSION,
  RECORD_SCHEMA_VERSION,
  VERIFIER_RESULT_SCHEMA_VERSION,
  type EffectContext,
  type EffectFailure,
  type EffectIdDerivationName,
  type EffectKeyring,
  type EffectKeyRotationBody,
  type EffectLinks,
  type EffectPhase,
  type EffectPredicate,
  type EffectScope,
  type EffectSegmentLine,
  type EffectVerification,
  type EffectVerifierResult,
  type VerificationResult,
} from './types.js';

// Verifier interface (src/effects/verifiers; re-exported for compatibility)

export { createVerifierRegistry } from './verifiers/registry.js';
export type {
  EffectVerifier,
  EffectVerifierObservation,
  EffectVerifierRegistry,
  EffectVerifierRequest,
} from './verifiers/types.js';

// Ledger handle
export interface OpenEffectLedgerOptions {
  projectDir: string;
  /** Host-configured scope. Never derived from model input. */
  scope: EffectScope;
  /** This process's segment writer ID. */
  writer: string;
  /** Required for writes; reads and verification need only public keys. */
  keyProvider?: LedgerKeyProvider;
  signerProvider?: LedgerSignerProvider;
  /** Epoch milliseconds. */
  clock?: () => number;
  /** Independent checkpoint sink. Defaults to the git ref sink on `projectDir`. */
  sink?: CheckpointSink;
  verifiers?: EffectVerifierRegistry;
  lockTimeoutMs?: number;
}

export class EffectLedger {
  readonly projectDir: string;
  readonly scope: EffectScope;
  readonly writer: string;
  readonly sink: CheckpointSink;
  readonly verifiers: EffectVerifierRegistry;
  readonly lockTimeoutMs: number;
  private keyProvider?: LedgerKeyProvider;
  private signerProvider?: LedgerSignerProvider;
  private readonly clock: () => number;

  constructor(options: OpenEffectLedgerOptions) {
    if (!options || typeof options.projectDir !== 'string' || !options.projectDir) throw usageError('Effect ledger needs a project directory', 'invalid-project');
    assertEffectScope(options.scope);
    assertWriterId(options.writer);
    this.projectDir = options.projectDir;
    this.scope = structuredClone(options.scope);
    this.writer = options.writer;
    if (options.keyProvider && options.signerProvider) throw usageError('Pass only one signing provider', 'signer-provider-conflict');
    this.keyProvider = options.keyProvider;
    this.signerProvider = options.signerProvider;
    this.clock = options.clock ?? Date.now;
    this.sink = options.sink ?? gitRefCheckpointSink({ repoDir: options.projectDir, subsystem: options.scope.subsystem });
    this.verifiers = options.verifiers ?? createVerifierRegistry();
    this.lockTimeoutMs = options.lockTimeoutMs ?? 30_000;
  }

  /** Resolved on every call, so an artifact root that goes away fails closed (exit 7). */
  paths(): LedgerPaths { return resolveLedgerPaths(this.projectDir, this.scope.subsystem); }

  now(): string {
    const value = this.clock();
    if (!Number.isFinite(value)) throw new EffectLedgerError('internal', 'Effect ledger clock returned an invalid time');
    return new Date(value).toISOString();
  }

  async signingPreflight(): Promise<void> { await (this.signerProvider ?? this.keyProvider)?.preflight?.(); }

  async signingKey(): Promise<LedgerSigningKey> {
    if (this.signerProvider) {
      const signer = await this.signerProvider.load();
      if (signer instanceof LedgerSigningKey) return signer;
      await signer.dispose();
      throw new EffectLedgerError('key-unavailable', 'Signer is not exportable', 'signer-not-exportable');
    }
    if (!this.keyProvider) throw new EffectLedgerError('key-unavailable', 'Effect ledger writes need a key provider', 'key-unavailable');
    return this.keyProvider.load();
  }

  async signerIdentity(): Promise<Pick<LedgerSigner, 'keyid' | 'publicKey'>> {
    return readCaptureIdentity(async () => {
      const signer = await this.signer();
      try { return { keyid: signer.keyid, publicKey: signer.publicKey }; } finally { await signer.dispose(); }
    });
  }
  async signer(): Promise<LedgerSigner> {
    if (this.signerProvider) return this.signerProvider.load();
    return this.signingKey();
  }
  useSignerProvider(provider: LedgerSignerProvider): void { this.keyProvider = undefined; this.signerProvider = provider; }

  /** Switch to another key provider, for example after `rotateKey`. */
  useKeyProvider(provider: LedgerKeyProvider): void { this.keyProvider = provider; this.signerProvider = undefined; }

  toJSON(): { scope: EffectScope; writer: string } { return { scope: this.scope, writer: this.writer }; }
}

export function openEffectLedger(options: OpenEffectLedgerOptions): EffectLedger {
  return new EffectLedger(options);
}

// Receipts and lookup results
export { lookupEffect, type EffectLookup, type EffectLookupStatus, type EffectRecordSummary } from './reader.js';

export interface EffectReceipt {
  effectId: string;
  idDerivation: EffectIdDerivationName;
  phase: Exclude<EffectPhase, 'tombstone'>;
  payloadDigest: string;
  writer: string;
  seq: number;
  recordHash: string;
  /** True when an existing record was returned and nothing was appended. */
  idempotent: boolean;
  exitCode: EffectExitCode;
}

// Internals

async function prepareWrite(ledger: EffectLedger): Promise<{ paths: LedgerPaths; indexKey: Buffer }> {
  await ledger.signingPreflight();
  const paths = ledger.paths();
  await ensureLedgerDirectories(paths);
  return { paths, indexKey: await loadIndexKey(paths) };
}

interface AppendPlan {
  role?: IndexRole;
  build(seq: number, prev: string | null, recordedAt: string): EffectPredicate;
}

/**
 * Sign and append one record under this writer's lock. With a `role`, the
 * record is appended only after its exclusive index claim wins; a lost claim
 * returns the winning index entry instead.
 */
async function appendRecord(ledger: EffectLedger, plan: AppendPlan, effectIdValue: string): Promise<{ line: EffectSegmentLine; lost?: IndexEntry }> {
  const { paths, indexKey } = await prepareWrite(ledger);
  const key = await ledger.signer();
  try { return await withLedgerLock(paths, `writer-${ledger.writer}`, ledger.lockTimeoutMs, async () => {
    // Read the clock after the keyring exists, so a genesis keyring published by
    // a concurrent process is never newer than this record.
    const keyring = await requireKeyring(ledger);
    const recordedAt = receiptRecordedAt(ledger) ?? ledger.now();
    assertSigningKeyActive(keyring, key, recordedAt);
    await repairPending(paths, ledger.writer, ledger.scope);
    const head = await segmentHead(paths, ledger.writer, keyring, ledger.scope);
    await ledger.signingPreflight();
    const predicate = plan.build(head.count, head.hash, recordedAt);
    await assertGrantSigningAuthority(ledger, predicate.authorizationGrant, key.keyid, recordedAt);
    assertRecordClock(ledger, recordedAt, head.recordedAt);
    const signal = auditOperationSignal();
    signal?.throwIfAborted();
    const line = await signSegmentLine(statementFor(predicate), key, undefined, activeKey(keyring));
    await assertSigningState(ledger, keyring, key);
    await assertGrantSigningAuthority(ledger, predicate.authorizationGrant, key.keyid, recordedAt);
    await recheckGrantCommit();
    signal?.throwIfAborted();
    if (plan.role) {
      const name = indexName(indexKey, ledger.scope, effectIdValue, plan.role);
      const entry: IndexEntry = {
        schemaVersion: INDEX_SCHEMA_VERSION, role: plan.role, effectId: effectIdValue, payloadDigest: predicate.payloadDigest,
        phase: predicate.phase as IndexEntry['phase'], writer: ledger.writer, seq: predicate.seq, recordHash: line.recordHash,
      };
      recheckGrantCommitNow();
      await writePending(paths, ledger.writer, { indexName: name, line });
      try { await assertSigningState(ledger, keyring, key); await assertGrantSigningAuthority(ledger, predicate.authorizationGrant, key.keyid, recordedAt); await recheckGrantCommit(); }
      catch (error) { await clearPending(paths, ledger.writer); throw error; }
      try { signal?.throwIfAborted(); recheckGrantCommitNow(); } catch (error) { await clearPending(paths, ledger.writer); throw error; }
      let claimed;
      try { claimed = await claimIndex(paths, name, entry); }
      catch (error) {
        // A cancelled publish stopped before link. Other I/O failures may
        // have committed the index and need the pending line for recovery.
        if (signal?.aborted && error === signal.reason) await clearPending(paths, ledger.writer);
        throw error;
      }
      if (!claimed) {
        await clearPending(paths, ledger.writer);
        const winner = await readIndexEntry(paths, name);
        if (!winner) throw new EffectLedgerError('internal', 'Effect index claim was lost but no winner is readable');
        return { line, lost: winner };
      }
      // The index claim commits this line; only I/O and cleanup remain.
      markSourceRecorded(key);
      await appendSegmentLine(paths, ledger.writer, line);
      await clearPending(paths, ledger.writer);
    } else {
      await appendSegmentLine(paths, ledger.writer, line, signal);
      markSourceRecorded(key);
    }
    return { line };
  }); } finally { await key.dispose(); }
}

/** Decode and verify the intent record an index entry points at. */
async function intentRecord(ledger: EffectLedger, paths: LedgerPaths, entry: IndexEntry): Promise<DecodedLine> {
  const segment = await readWriterSegment(paths, entry.writer);
  const read = segment?.lines[entry.seq];
  if (!read?.decoded) throw integrityError('index-dangling', 'The effect index points at a missing intent record; run verify');
  const keyring = await readKeyring(paths);
  assertKeyring(keyring, ledger.scope);
  const previous = entry.seq === 0 ? null : segment!.lines[entry.seq - 1]?.decoded?.line.recordHash ?? null;
  const failures = lineFailures(keyring, ledger.scope, entry.writer, entry.seq, read.decoded, previous);
  if (failures.length || read.decoded.line.recordHash !== entry.recordHash || read.decoded.statement.predicate.effectId !== entry.effectId) {
    throw integrityError(failures[0] ?? 'index-segment-mismatch');
  }
  return read.decoded;
}

async function requireIntent(ledger: EffectLedger, id: string): Promise<{ paths: LedgerPaths; indexKey: Buffer; entry: IndexEntry; intent: EffectPredicate }> {
  assertEffectId(id);
  const { paths, indexKey } = await prepareWrite(ledger);
  const entry = await readIndexEntry(paths, indexName(indexKey, ledger.scope, id, 'intent'));
  if (!entry) throw usageError('No intent is recorded for this effect ID', 'intent-missing');
  const intent = (await intentRecord(ledger, paths, entry)).statement.predicate;
  if (intent.phase === 'tombstone') throw usageError('The intent for this effect ID has been purged', 'intent-purged');
  return { paths, indexKey, entry, intent };
}

function basePredicate(intent: EffectPredicate, phase: EffectPhase, payloadDigest: string, links: EffectLinks | undefined, writer: string, seq: number, prev: string | null, recordedAt: string): EffectPredicate {
  return {
    schemaVersion: RECORD_SCHEMA_VERSION, effectId: intent.effectId, idDerivation: intent.idDerivation,
    scope: intent.scope, kind: intent.kind, target: intent.target, context: intent.context, phase,
    payloadDigest, writer, seq, prev, recordedAt, links: structuredClone(links ?? {}),
  };
}

// Public operations

export interface RecordIntentInput {
  authorizationGrant?: import('./authorization-grant.js').AuthorizationGrant;
  kind: string;
  target: string;
  context: EffectContext;
  payloadDigest: string;
  derivation?: EffectIdDerivationName;
  links?: EffectLinks;
}

/**
 * Append a signed `intent` before the effect. The same ID with the same payload
 * digest returns the first receipt (`idempotent: true`); a different digest is
 * a conflict (exit 5). Nothing is appended in either case.
 */
export async function recordIntent(ledger: EffectLedger, input: RecordIntentInput): Promise<EffectReceipt> {
  const derivation = input?.derivation ?? defaultDerivationFor(input?.kind);
  const id = deriveEffectId({ scope: ledger.scope, kind: input.kind, target: input.target, context: input.context }, derivation);
  assertPayloadDigest(input.payloadDigest);
  const { paths, indexKey } = await prepareWrite(ledger);
  const existing = await readIndexEntry(paths, indexName(indexKey, ledger.scope, id, 'intent'));
  const settle = (entry: IndexEntry) => {
    if (entry.payloadDigest !== input.payloadDigest) throw conflictError();
    return receiptFromEntry(entry, derivation, true);
  };
  if (existing) return settle(existing);
  const { line, lost } = await appendRecord(ledger, {
    role: 'intent',
    build: (seq, prev, recordedAt) => ({
      schemaVersion: input.authorizationGrant?.apiVersion === 'authorization-grant.aiwg.io/v3' ? 'aiwg.effect.record.v2' : RECORD_SCHEMA_VERSION, effectId: id, idDerivation: derivation, scope: ledger.scope,
      kind: input.kind, target: input.target, context: structuredClone(input.context), phase: 'intent',
      payloadDigest: input.payloadDigest, writer: ledger.writer, seq, prev, recordedAt, links: structuredClone(input.links ?? {}),
      ...(input.authorizationGrant ? { authorizationGrant: structuredClone(input.authorizationGrant) } : {}),
    }),
  }, id);
  if (lost) return settle(lost);
  return receiptFromLine(line, JSON.parse(Buffer.from(line.envelope.payload, 'base64').toString('utf8')).predicate as EffectPredicate);
}

export interface RecordOutcomeInput {
  phase: 'completed' | 'failed';
  payloadDigest: string;
  /** Required for `completed`; its result must be `present`. */
  verification?: EffectVerification;
  /** Required for `failed`. */
  failure?: EffectFailure;
  links?: EffectLinks;
}

/**
 * Append the terminal outcome. The first outcome for an ID wins across writers;
 * repeating it returns the existing receipt, and a different terminal outcome
 * or payload digest is a conflict.
 */
export async function recordOutcome(ledger: EffectLedger, id: string, input: RecordOutcomeInput): Promise<EffectReceipt> {
  if (input?.phase !== 'completed' && input?.phase !== 'failed') throw usageError('Outcome phase must be completed or failed', 'invalid-phase');
  assertPayloadDigest(input.payloadDigest);
  if (input.phase === 'completed' && input.verification?.result !== 'present') throw usageError('A completed outcome needs a present verification', 'completed-without-present');
  if (input.phase === 'failed' && !input.failure) throw usageError('A failed outcome needs a failure reason', 'failed-without-reason');
  const { paths, indexKey, entry, intent } = await requireIntent(ledger, id);
  if (entry.payloadDigest !== input.payloadDigest) throw conflictError();
  const outcomeName = indexName(indexKey, ledger.scope, id, 'outcome');
  const settle = (winner: IndexEntry) => {
    if (winner.phase !== input.phase || winner.payloadDigest !== input.payloadDigest) {
      throw new EffectLedgerError('conflict', 'A different outcome is already recorded for this effect ID', 'outcome-conflict');
    }
    return receiptFromEntry(winner, intent.idDerivation, true);
  };
  const existing = await readIndexEntry(paths, outcomeName);
  if (existing) return settle(existing);
  const { line, lost } = await appendRecord(ledger, {
    role: 'outcome',
    build: (seq, prev, recordedAt) => ({
      ...basePredicate(intent, input.phase, input.payloadDigest, input.links, ledger.writer, seq, prev, recordedAt),
      ...(input.phase === 'completed' ? { verification: structuredClone(input.verification!) } : { failure: structuredClone(input.failure!) }),
    }),
  }, id);
  if (lost) return settle(lost);
  return receiptFromLine(line, { ...intent, phase: input.phase, writer: line.writer, seq: line.seq });
}

/** Append one `reconciled` record for one verifier attempt. History is never mutated. */
export async function recordReconciled(ledger: EffectLedger, id: string, verification: EffectVerification, links?: EffectLinks): Promise<EffectReceipt> {
  const { intent, entry } = await requireIntent(ledger, id);
  const { line } = await appendRecord(ledger, {
    build: (seq, prev, recordedAt) => ({
      ...basePredicate(intent, 'reconciled', entry.payloadDigest, links, ledger.writer, seq, prev, recordedAt),
      verification: structuredClone(verification),
    }),
  }, id);
  return receiptFromLine(line, { ...intent, phase: 'reconciled', writer: line.writer, seq: line.seq });
}

const EXIT_FOR_RESULT: Record<VerificationResult, 0 | 3 | 4> = { present: 0, absent: 3, unknown: 4 };

export interface ReconcileOptions extends RunVerifierOptions {
  /** Defaults to the ledger's registry. */
  verifiers?: EffectVerifierRegistry;
  links?: EffectLinks;
  /** Caller expectations passed to the verifier (digests and references only). */
  expected?: EffectVerifierExpectation;
}

export interface ReconcileOutcome {
  result: EffectVerifierResult;
  /** The appended `reconciled` record. */
  receipt: EffectReceipt;
  /**
   * For `present`: the `completed` outcome (appended now, or the existing one
   * when it was already recorded). `null` when the result is not `present` or
   * a different outcome (`failed`) is already recorded.
   */
  completed: EffectReceipt | null;
  /** The verifier's structured evidence behind `evidenceDigest`. Never written to the ledger. */
  evidence?: EffectVerifierEvidence;
}

/**
 * Reconcile one effect through its kind's verifier. Every call appends one
 * signed `reconciled` record; a `present` result also records `completed`
 * (first outcome wins). Earlier records are never mutated and the effect is
 * never replayed. With no registered verifier the result is `unknown` /
 * `verifier-missing`.
 */
export async function reconcileEffect(ledger: EffectLedger, id: string, options: ReconcileOptions = {}): Promise<ReconcileOutcome> {
  const { intent, entry } = await requireIntent(ledger, id);
  const registry = options.verifiers ?? ledger.verifiers;
  const run = await runVerifier(registry.get(intent.kind), {
    effectId: intent.effectId, scope: structuredClone(intent.scope), kind: intent.kind, target: intent.target!,
    context: structuredClone(intent.context!), payloadDigest: entry.payloadDigest, intentRecordedAt: intent.recordedAt,
    expected: structuredClone(options.expected ?? {}),
  }, options);
  const verification: EffectVerification = { verifier: run.verifier, ...run.observation, checkedAt: ledger.now() };
  const receipt = await recordReconciled(ledger, id, verification, options.links);
  const result: EffectVerifierResult = {
    schemaVersion: VERIFIER_RESULT_SCHEMA_VERSION, effectId: intent.effectId, kind: intent.kind,
    verification, exitCode: EXIT_FOR_RESULT[verification.result],
  };
  assertEffectSchema('verifierResult', result);
  let completed: EffectReceipt | null = null;
  if (verification.result === 'present') {
    try {
      completed = await recordOutcome(ledger, id, { phase: 'completed', payloadDigest: entry.payloadDigest, verification, links: options.links });
    } catch (error) {
      if (!(error instanceof EffectLedgerError) || error.reason !== 'outcome-conflict') throw error;
    }
  }
  return { result, receipt: { ...receipt, exitCode: result.exitCode }, completed, ...(run.evidence ? { evidence: run.evidence } : {}) };
}

/**
 * Create the genesis keyring for the loaded signing key when the ledger has
 * none, and return the keyring. Fails when the loaded key is not the active key.
 * Used only by explicit `aiwg effect keys init`; ordinary writes never create it.
 */
export async function initLedgerKeyring(ledger: EffectLedger): Promise<EffectKeyring> {
  const { paths } = await prepareWrite(ledger);
  const key = await ledger.signer();
  try { return await withLedgerLock(paths, 'keyring', ledger.lockTimeoutMs, async () => {
    const at = ledger.now();
    const keyring = await ensureKeyring(ledger, paths, key, at);
    markSourceRecorded(key);
    assertSigningKeyActive(keyring, key, ledger.now());
    return keyring;
  }); } finally { await key.dispose(); }
}

/** The stored keyring (public keys only), or null when the ledger has none. Never needs a signing key. */
export async function readLedgerKeyring(ledger: EffectLedger): Promise<EffectKeyring | null> {
  const stored = await readKeyring(ledger.paths());
  if (stored === null) return null;
  assertKeyring(stored, ledger.scope);
  return stored;
}

export interface RotateKeyOptions {
  effectiveAt?: string;
  reason?: EffectKeyRotationBody['reason'];
}

/**
 * Rotate the ledger key. The rotation is signed by the active (prior) key and
 * by the successor key; the prior key's window closes at `effectiveAt`. The
 * ledger handle switches to the successor provider.
 */
export async function rotateKey(ledger: EffectLedger, successorProvider: LedgerKeyProvider | LedgerSignerProvider, options: RotateKeyOptions = {}): Promise<EffectKeyring> {
  const { paths } = await prepareWrite(ledger);
  const prior = await ledger.signer();
  let successor: LedgerSigner | undefined;
  try {
  successor = await successorProvider.load();
  const effectiveAt = options.effectiveAt ?? ledger.now();
  const keyring = await withLedgerLock(paths, 'keyring', ledger.lockTimeoutMs, async () => {
    const current = await requireKeyring(ledger);
    const next = await rotateKeyring(current, prior, successor!, effectiveAt, options.reason ?? 'scheduled');
    await assertSigningState(ledger, current, prior);
    assertEffectSchema('keyring', next);
    await replaceFile(paths.root, paths.keyring, `${JSON.stringify(next, null, 2)}\n`);
    markSourceRecorded(prior); markSourceRecorded(successor!);
    return next;
  });
  ledger.useSignerProvider(successorProvider);
  return keyring;
  } finally { await prior.dispose(); if (successor !== prior) await successor?.dispose(); }
}

/** Stable JSON for CLI and API output; never contains key material. */
export function effectOutputJson(value: unknown): string {
  return canonicalJson(JSON.parse(JSON.stringify(value)) as unknown);
}
