/**
 * Effect record construction and decoding: in-toto Statement v1 predicates,
 * DSSE envelopes, segment lines and record hashes.
 *
 * Verifiers check the exact decoded payload bytes; they never reserialize a
 * statement before signature verification.
 *
 * @see docs/contracts/effect-ledger.v1.md "Envelope and record"
 */

import { canonicalJson, decodeBase64, dssePae } from '../security/artifact-trust.js';
import { authorizationGrantFailure } from './authorization-grant.js';
import { EFFECT_EXIT_CODES, integrityError } from './errors.js';
import type { EffectReceipt } from './ledger.js';
import type { IndexEntry } from './store.js';
import { effectIdDerivation, sha256Digest } from './identity.js';
import { signVerifiedPae, type LedgerSigner, type LedgerPublicIdentity } from './keys.js';
import { assertDigestOnly } from './redaction.js';
import { assertEffectSchema, isEffectSchemaValid } from './schema.js';
import {
  EFFECT_PREDICATE_TYPE,
  IN_TOTO_STATEMENT_TYPE,
  SEGMENT_LINE_SCHEMA_VERSION,
  STATEMENT_PAYLOAD_TYPE,
  type EffectIdDerivationName,
  type EffectPredicate,
  type EffectSegmentLine,
  type EffectStatement,
} from './types.js';

const sha256Hex = (value: string) => sha256Digest(value).slice('sha256:'.length);

/** Wrap a predicate in a Statement whose single subject is the target reference and its digest. */
export function statementFor(predicate: EffectPredicate): EffectStatement {
  const target = predicate.target;
  if (typeof target !== 'string') throw integrityError('statement-target-missing');
  return {
    _type: IN_TOTO_STATEMENT_TYPE,
    subject: [{ name: target, digest: { sha256: sha256Hex(target) } }],
    predicateType: predicate.schemaVersion === 'aiwg.effect.record.v2' ? 'https://aiwg.io/attestations/effect/v2' : EFFECT_PREDICATE_TYPE,
    predicate,
  };
}

/** `"sha256:"` plus hex SHA-256 of the DSSE PAE of exact payload bytes. */
export function recordHashFor(payload: Uint8Array): string {
  return sha256Digest(dssePae(STATEMENT_PAYLOAD_TYPE, payload));
}

/**
 * Validate, scan and sign a statement into a segment line. `recordHash` is the
 * PAE hash of the payload, except for a tombstone, which keeps the original.
 */
export async function signSegmentLine(statement: EffectStatement, key: LedgerSigner, recordHash?: string, pin: LedgerPublicIdentity = key): Promise<EffectSegmentLine> {
  const modern = statement.predicate.authorizationGrant?.apiVersion === 'authorization-grant.aiwg.io/v3';
  if (modern !== (statement.predicate.schemaVersion === 'aiwg.effect.record.v2')
    || modern !== (statement.predicateType === 'https://aiwg.io/attestations/effect/v2')) throw integrityError('record-version-mismatch');
  assertDigestOnly(statement);
  assertEffectSchema(modern ? 'recordV2' : 'record', statement);
  const grantFailure = authorizationGrantFailure(statement.predicate);
  if (grantFailure) throw integrityError(grantFailure);
  const payload = Buffer.from(canonicalJson(statement), 'utf8');
  const line: EffectSegmentLine = {
    schemaVersion: modern ? 'aiwg.effect.segment-line.v2' : SEGMENT_LINE_SCHEMA_VERSION,
    writer: statement.predicate.writer,
    seq: statement.predicate.seq,
    recordHash: recordHash ?? recordHashFor(payload),
    envelope: {
      payloadType: STATEMENT_PAYLOAD_TYPE,
      payload: payload.toString('base64'),
      signatures: [{ keyid: key.keyid, sig: await signVerifiedPae(key, STATEMENT_PAYLOAD_TYPE, payload, pin) }],
    },
  };
  assertEffectSchema(modern ? 'recordV2' : 'record', line);
  return line;
}

export interface DecodedLine {
  line: EffectSegmentLine;
  payload: Buffer;
  statement: EffectStatement;
}

/**
 * Parse one segment line and its statement. Returns a failure reason instead of
 * throwing so the verifier can report every broken line.
 */
export function decodeSegmentLine(text: string): DecodedLine | { failure: string } {
  let line: unknown;
  try { line = JSON.parse(text); } catch { return { failure: 'segment-line-malformed' }; }
  if ((!isEffectSchemaValid('record', line) && !isEffectSchemaValid('recordV2', line)) || (line as { envelope?: unknown }).envelope === undefined) return { failure: 'segment-line-schema-invalid' };
  const typed = line as EffectSegmentLine;
  let payload: Buffer;
  try { payload = decodeBase64(typed.envelope.payload, 'payload'); } catch { return { failure: 'segment-line-malformed' }; }
  let statement: unknown;
  try { statement = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(payload)); } catch { return { failure: 'statement-malformed' }; }
  if (canonicalJson(statement) !== payload.toString('utf8')) return { failure: 'statement-not-canonical' };
  if ((!isEffectSchemaValid('record', statement) && !isEffectSchemaValid('recordV2', statement)) || (statement as { predicate?: unknown }).predicate === undefined) return { failure: 'statement-schema-invalid' };
  const parsed = statement as EffectStatement;
  const modern = parsed.predicate.schemaVersion === 'aiwg.effect.record.v2';
  if (modern !== (typed.schemaVersion === 'aiwg.effect.segment-line.v2')
    || modern !== (parsed.predicateType === 'https://aiwg.io/attestations/effect/v2')
    || modern !== (parsed.predicate.authorizationGrant?.apiVersion === 'authorization-grant.aiwg.io/v3')) return { failure: 'record-version-mismatch' };
  return { line: typed, payload, statement: parsed };
}

/** Recompute a non-tombstone record's ID from its signed identity fields. */
export function effectIdBindingHolds(predicate: EffectPredicate): boolean {
  if (predicate.phase === 'tombstone') return true;
  try {
    return effectIdDerivation(predicate.idDerivation).derive({
      scope: predicate.scope, kind: predicate.kind, target: predicate.target!, context: predicate.context!,
    }) === predicate.effectId;
  } catch { return false; }
}

/** The subject binds the target (or, for a tombstone, the effect ID) to its digest. */
export function subjectBindingHolds(statement: EffectStatement): boolean {
  const [subject] = statement.subject;
  if (statement.predicate.phase === 'tombstone') return subject.name === `aiwg-effect:${statement.predicate.effectId}`;
  return subject.name === statement.predicate.target && subject.digest.sha256 === sha256Hex(subject.name);
}

/** The time a record's signature must fall inside its key window. */
export function signedAt(predicate: EffectPredicate): string {
  return predicate.phase === 'tombstone' ? predicate.tombstone!.purgedAt : predicate.recordedAt;
}

/** Receipts contain only the signed record references and idempotence result. */
export function receiptFromEntry(entry: IndexEntry, idDerivation: EffectIdDerivationName, idempotent: boolean): EffectReceipt {
  return {
    effectId: entry.effectId, idDerivation, phase: entry.phase, payloadDigest: entry.payloadDigest,
    writer: entry.writer, seq: entry.seq, recordHash: entry.recordHash, idempotent, exitCode: EFFECT_EXIT_CODES.ok,
  };
}

export function receiptFromLine(line: EffectSegmentLine, predicate: EffectPredicate): EffectReceipt {
  return {
    effectId: predicate.effectId, idDerivation: predicate.idDerivation, phase: predicate.phase as EffectReceipt['phase'],
    payloadDigest: predicate.payloadDigest, writer: line.writer, seq: line.seq, recordHash: line.recordHash,
    idempotent: false, exitCode: EFFECT_EXIT_CODES.ok,
  };
}
