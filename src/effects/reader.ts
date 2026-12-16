/**
 * Read-side helpers shared by lookup, verification and purge: the keyring,
 * decoded segments, and the per-line checks that bind a signed record to its
 * segment position, chain, scope, identity and key window.
 */

import { readFile } from 'node:fs/promises';
import { canonicalJson } from '../security/artifact-trust.js';
import { authorizationGrantFailure } from './authorization-grant.js';
import { EFFECT_EXIT_CODES, integrityError } from './errors.js';
import { assertKeyring, checkSignature } from './keyring.js';
import {
  decodeSegmentLine,
  effectIdBindingHolds,
  recordHashFor,
  signedAt,
  subjectBindingHolds,
  type DecodedLine,
} from './records.js';
import { listWriters, readSegment, type LedgerPaths } from './store.js';
import { assertEffectId } from './identity.js';
import type { EffectLedger } from './ledger.js';
import type { EffectFailure, EffectKeyring, EffectPhase, EffectScope, EffectTombstone, EffectVerification, VerificationResult } from './types.js';
import type { EffectExitCode } from './errors.js';
import { STATEMENT_PAYLOAD_TYPE } from './types.js';

/** The stored keyring, or null before the first write. Not verified here. */
export async function readKeyring(paths: LedgerPaths): Promise<unknown | null> {
  let raw: string;
  try { raw = await readFile(paths.keyring, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try { return JSON.parse(raw) as unknown; } catch { throw integrityError('keyring-malformed'); }
}

export interface ReadLine {
  writer: string;
  index: number;
  text: string;
  decoded?: DecodedLine;
  failure?: string;
}

export interface ReadSegment {
  writer: string;
  torn: boolean;
  lines: ReadLine[];
}

export async function readWriterSegment(paths: LedgerPaths, writer: string): Promise<ReadSegment | null> {
  const segment = await readSegment(paths, writer);
  if (!segment) return null;
  return {
    writer,
    torn: segment.torn,
    lines: segment.lines.map((text, index) => {
      const decoded = decodeSegmentLine(text);
      return 'failure' in decoded ? { writer, index, text, failure: decoded.failure } : { writer, index, text, decoded };
    }),
  };
}

export async function readAllSegments(paths: LedgerPaths): Promise<ReadSegment[]> {
  const out: ReadSegment[] = [];
  for (const writer of await listWriters(paths)) {
    const segment = await readWriterSegment(paths, writer);
    if (segment) out.push(segment);
  }
  return out;
}

/**
 * Every check that binds one decoded line to its place. Returns the failure
 * reasons (empty when the line verifies).
 */
export function lineFailures(
  keyring: EffectKeyring,
  scope: EffectScope,
  writer: string,
  index: number,
  decoded: DecodedLine,
  previousHash: string | null,
): string[] {
  const failures: string[] = [];
  const { line, payload, statement } = decoded;
  const predicate = statement.predicate;
  const grantFailure = authorizationGrantFailure(predicate);
  if (grantFailure) failures.push(grantFailure);
  if (line.writer !== writer || predicate.writer !== writer) failures.push('writer-mismatch');
  if (line.seq !== index || predicate.seq !== index) failures.push('seq-mismatch');
  if (predicate.prev !== previousHash) failures.push('chain-broken');
  if (canonicalJson(predicate.scope) !== canonicalJson(scope)) failures.push('scope-mismatch');
  if (!subjectBindingHolds(statement)) failures.push('subject-mismatch');
  if (!effectIdBindingHolds(predicate)) failures.push('effect-id-mismatch');
  if (predicate.phase === 'tombstone') {
    if (predicate.tombstone!.originalRecordHash !== line.recordHash) failures.push('record-hash-mismatch');
    if (!keyring.keys.some(key => key.keyid === predicate.tombstone!.originalKeyid)) failures.push('unknown-keyid');
  } else if (recordHashFor(payload) !== line.recordHash) {
    failures.push('record-hash-mismatch');
  }
  const at = signedAt(predicate);
  for (const signature of line.envelope.signatures) {
    const check = checkSignature(keyring, signature.keyid, signature.sig, STATEMENT_PAYLOAD_TYPE, payload, at);
    if (check !== 'ok') { failures.push(check); break; }
  }
  return [...new Set(failures)];
}

/** Merge order for readers: `(recordedAt, writer, seq)`. */
export function mergeOrder(a: DecodedLine, b: DecodedLine): number {
  const left = a.statement.predicate;
  const right = b.statement.predicate;
  const time = Date.parse(left.recordedAt) - Date.parse(right.recordedAt);
  if (time !== 0) return time;
  if (left.writer !== right.writer) return left.writer < right.writer ? -1 : 1;
  return left.seq - right.seq;
}

/** Read and authenticate the head before appending or recovering a pending append. */
interface SegmentHead { count: number; hash: string | null; recordedAt?: string }

export async function segmentHead(paths: LedgerPaths, writer: string, keyring: EffectKeyring, scope: EffectScope): Promise<SegmentHead> {
  const segment = await readSegment(paths, writer);
  if (!segment) return { count: 0, hash: null };
  if (segment.torn) throw integrityError('segment-torn', 'Effect ledger segment has a torn tail; run verify');
  if (!segment.lines.length) return { count: 0, hash: null };
  const last = decodeSegmentLine(segment.lines.at(-1)!);
  if ('failure' in last) throw integrityError(last.failure, 'Effect ledger segment head is malformed; run verify');
  // Authenticate only the head; full chain verification remains verifyLedger's job.
  // Reuse the reader's checks, including tombstone hashes and signing-time key windows.
  const failures = lineFailures(keyring, scope, writer, segment.lines.length - 1, last, last.statement.predicate.prev);
  if (failures.length) throw integrityError(failures[0], 'Effect ledger segment head failed verification; run verify');
  return { count: segment.lines.length, hash: last.line.recordHash, recordedAt: last.statement.predicate.recordedAt };
}


export interface EffectRecordSummary {
  phase: EffectPhase;
  writer: string;
  seq: number;
  recordHash: string;
  recordedAt: string;
  payloadDigest: string;
  keyid: string;
  verification?: EffectVerification;
  failure?: EffectFailure;
  tombstone?: EffectTombstone;
}

export type EffectLookupStatus = 'none' | 'intent' | 'completed' | 'failed' | 'reconciled' | 'tombstoned';

export interface EffectLookup {
  effectId: string;
  found: boolean;
  status: EffectLookupStatus;
  result?: VerificationResult;
  kind?: string;
  target?: string;
  tombstoned: boolean;
  records: EffectRecordSummary[];
  exitCode: EffectExitCode;
}

const EXIT_FOR_RESULT: Record<VerificationResult, 0 | 3 | 4> = { present: 0, absent: 3, unknown: 4 };

function summarize(decoded: DecodedLine): EffectRecordSummary {
  const predicate = decoded.statement.predicate;
  return {
    phase: predicate.phase, writer: decoded.line.writer, seq: decoded.line.seq, recordHash: decoded.line.recordHash,
    recordedAt: predicate.recordedAt, payloadDigest: predicate.payloadDigest, keyid: decoded.line.envelope.signatures[0].keyid,
    ...(predicate.verification ? { verification: structuredClone(predicate.verification) } : {}),
    ...(predicate.failure ? { failure: structuredClone(predicate.failure) } : {}),
    ...(predicate.tombstone ? { tombstone: structuredClone(predicate.tombstone) } : {}),
  };
}

/**
 * Look up everything recorded for an effect ID, merged across writers. Every
 * returned record is signature- and chain-checked; a failure is exit 6.
 * A tombstoned record is returned without its target, context or outcome body.
 */
export async function lookupEffect(ledger: EffectLedger, id: string): Promise<EffectLookup> {
  assertEffectId(id);
  const paths = ledger.paths();
  const keyring = await readKeyring(paths);
  const none: EffectLookup = { effectId: id, found: false, status: 'none', tombstoned: false, records: [], exitCode: EFFECT_EXIT_CODES.absent };
  if (keyring === null) return none;
  assertKeyring(keyring, ledger.scope);
  const matches: DecodedLine[] = [];
  for (const segment of await readAllSegments(paths)) {
    let previous: string | null = null;
    for (const read of segment.lines) {
      if (!read.decoded) throw integrityError(read.failure!);
      if (read.decoded.statement.predicate.effectId === id) {
        const failures = lineFailures(keyring, ledger.scope, segment.writer, read.index, read.decoded, previous);
        if (failures.length) throw integrityError(failures[0]);
        matches.push(read.decoded);
      }
      previous = read.decoded.line.recordHash;
    }
  }
  if (!matches.length) return none;
  matches.sort(mergeOrder);
  const records = matches.map(summarize);
  const live = matches.map(item => item.statement.predicate).filter(predicate => predicate.phase !== 'tombstone');
  const tombstoned = records.some(record => record.phase === 'tombstone');
  const identity = live[0];
  const base = { effectId: id, found: true, tombstoned, records, kind: matches[0].statement.predicate.kind, ...(identity?.target ? { target: identity.target } : {}) };
  const outcomes = records.filter(record => record.phase === 'completed' || record.phase === 'failed' || record.phase === 'reconciled');
  const latest = outcomes.at(-1);
  if (!latest) {
    if (!live.length) {
      const phases = records.map(record => record.tombstone!.originalPhase);
      const exitCode = phases.includes('completed') ? EFFECT_EXIT_CODES.ok : phases.includes('failed') ? EFFECT_EXIT_CODES.absent : EFFECT_EXIT_CODES.unknown;
      return { ...base, status: 'tombstoned', exitCode };
    }
    return { ...base, status: 'intent', exitCode: EFFECT_EXIT_CODES.unknown };
  }
  if (latest.phase === 'completed') return { ...base, status: 'completed', result: 'present', exitCode: EFFECT_EXIT_CODES.ok };
  if (latest.phase === 'failed') return { ...base, status: 'failed', exitCode: EFFECT_EXIT_CODES.absent };
  const result = latest.verification!.result;
  return { ...base, status: 'reconciled', result, exitCode: EXIT_FOR_RESULT[result] };
}
