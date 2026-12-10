// Reads signed ledger snapshots and digest-bound authorization artifacts without writes.
import { lstat, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { integrityError } from './errors.js';
import { payloadDigest } from './identity.js';
import { assertKeyring } from './keyring.js';
import type { EffectLedger } from './ledger.js';
import { lineFailures, mergeOrder, readAllSegments, readKeyring } from './reader.js';
import { verifyLedger, type VerifyLedgerOptions } from './verify.js';
import type { DecodedLine } from './records.js';
import type { EffectPredicate } from './types.js';
import { readHitlReceipt } from '../policy/hitl-validation.js';
import type { AuthorizationTier } from './authorization-grant.js';
import { assertDecisionEffectBinding, type DecisionEffectBinding } from './decision-binding.js';

export async function decisionEvidence(ledger: EffectLedger, options: VerifyLedgerOptions = {}): Promise<DecodedLine[]> {
  const verified = await verifyLedger(ledger, options);
  if (!verified.ok) throw integrityError('decision-ledger-invalid');
  const segments = await readAllSegments(ledger.paths());
  const count = segments.reduce((n, segment) => n + segment.lines.length, 0);
  if (count !== verified.records || segments.length !== verified.writers.length) throw integrityError('ledger-changed-during-read');
  if (!count) return [];
  const ring = await readKeyring(ledger.paths());
  assertKeyring(ring, ledger.scope);
  const lines: DecodedLine[] = [];
  for (const segment of segments) {
    const head = verified.writers.find(writer => writer.writer === segment.writer);
    if (segment.torn || segment.lines.at(-1)?.decoded?.line.recordHash !== head?.headHash) throw integrityError('ledger-changed-during-read');
    let previous: string | null = null;
    for (const read of segment.lines) {
      if (!read.decoded || lineFailures(ring, ledger.scope, segment.writer, read.index, read.decoded, previous).length) {
        throw integrityError('decision-ledger-invalid');
      }
      previous = read.decoded.line.recordHash;
      lines.push(read.decoded);
    }
  }
  return lines.sort(mergeOrder);
}

export interface DecisionReceipt {
  tier: AuthorizationTier;
  decision: 'auto-authorized' | 'deny' | 'escalate';
  decisionEffect?: DecisionEffectBinding;
}

export function isDecisionReceipt(predicate: EffectPredicate): boolean {
  return predicate.phase === 'intent' && predicate.kind === 'file.digest'
    && typeof predicate.context?.receiptDigest === 'string' && typeof predicate.context?.decision === 'string';
}

export async function readDecisionReceipt(ledger: EffectLedger, predicate: EffectPredicate): Promise<DecisionReceipt> {
  // Read only the existing content-addressed receipt directory, never an arbitrary ledger target.
  const file = join(ledger.paths().root, '..', 'authorization', `${predicate.payloadDigest.slice(7)}.json`);
  if (predicate.target !== `file:${resolve(file)}@${predicate.payloadDigest}`) throw integrityError('decision-receipt-binding');
  let bytes: Buffer;
  try {
    if (!(await lstat(file)).isFile()) throw new Error('Not a receipt file');
    bytes = await readFile(file);
  } catch { throw integrityError('decision-receipt-unavailable'); }
  if (payloadDigest(bytes) !== predicate.payloadDigest || predicate.context?.receiptDigest !== predicate.payloadDigest) {
    throw integrityError('decision-receipt-digest');
  }
  let value: DecisionReceipt & { kind?: string };
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw integrityError('decision-receipt-invalid'); }
  if (value?.kind !== 'hitl-authorization' || !['auto-authorized', 'deny', 'escalate'].includes(value.decision)
    || value.decision !== predicate.context?.decision) throw integrityError('decision-receipt-invalid');
  if (value.decisionEffect !== undefined) {
    try { assertDecisionEffectBinding(value.decisionEffect); } catch { throw integrityError('decision-binding-invalid'); }
  }
  try { return readHitlReceipt(value); } catch { throw integrityError('decision-receipt-invalid'); }
}
