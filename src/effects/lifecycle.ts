/**
 * D10 retention for effect records. A purge replaces each record's envelope
 * with a signed tombstone that keeps the effect ID, kind, payload digest, chain
 * position, links and subject digest, and names the original record hash and
 * keyid, so the chain still verifies. Target, context and outcome bodies are
 * dropped. The effect-ID index is never deleted, so a purged ID cannot be
 * replayed as new.
 *
 * @see docs/contracts/effect-ledger.v1.md "Retention and tombstones"
 */

import { readFile } from 'node:fs/promises';
import { markSourceRecorded } from './key-source-cleanup.js';
import { canonicalJson } from '../security/artifact-trust.js';
import { readPurgePlan, publishPurgePlan, purgePlanDigest, purgeRecordSnapshot, withPurgeWriterLocks, PURGE_PLAN_LIMIT, type PurgePlan } from './purge-progress.js';
import { assertSigningState, signingHostDigest } from './signing-state.js';
import { validateDecisionLifecyclePolicy, type DecisionLifecyclePolicy } from '../decision/lifecycle.js';
import { EffectLedgerError, integrityError, usageError } from './errors.js';
import { assertEffectId, sha256Digest } from './identity.js';
import { activeKey, assertKeyring, keyValidAt } from './keyring.js';
import { lookupEffect, type EffectLedger } from './ledger.js';
import { lineFailures, readKeyring, readWriterSegment } from './reader.js';
import { signSegmentLine } from './records.js';
import { ensureLedgerDirectories, segmentFile } from './store.js';
import { EFFECT_PREDICATE_TYPE, IN_TOTO_STATEMENT_TYPE, RECORD_SCHEMA_VERSION, type EffectPredicate, type EffectStatement } from './types.js';

/** Ledger records bind the D10 `receipt` surface until a dedicated surface exists. */
export const EFFECT_RETENTION_POLICY = 'decision-lifecycle/v1#receipt' as const;

export interface PurgeEffectOptions {
  lifecycle: DecisionLifecyclePolicy;
  /** A D10 legal hold on this effect blocks purge. */
  legalHold?: boolean;
  /** Explicitly resume the existing verified plan, without signing again. */
  retry?: boolean;
}

export interface PurgeEffectResult {
  effectId: string;
  tombstoned: number;
  alreadyTombstoned: number;
  retentionPolicy: typeof EFFECT_RETENTION_POLICY;
}

const refused = (reason: string, message: string) => new EffectLedgerError('purge-refused', message, reason);

/**
 * Purge one effect's records to tombstones. Refused while a legal hold applies,
 * before the D10 receipt retention has elapsed, and while the intent has no
 * definitive outcome (completed, failed, or a present/absent reconcile).
 */
export async function purgeEffect(ledger: EffectLedger, id: string, options: PurgeEffectOptions): Promise<PurgeEffectResult> {
  assertEffectId(id);
  try { validateDecisionLifecyclePolicy(options?.lifecycle); }
  catch { throw usageError('Purge needs a complete decision-lifecycle/v1 policy', 'lifecycle-invalid'); }
  const rule = options.lifecycle.surfaces.receipt;
  if (options.legalHold) throw refused('legal-hold', 'A legal hold blocks purging this effect');
  const paths = ledger.paths();
  const policyDigest = sha256Digest(canonicalJson(options.lifecycle));
  const validatePolicy = () => {
    if (options.legalHold || sha256Digest(canonicalJson(options.lifecycle)) !== policyDigest) throw refused('purge-policy-drift', 'Retention policy or legal hold changed');
  };
  const pending = await readPurgePlan(paths);
  if (pending) {
    if (pending.effectId !== id || !options.retry) throw refused('purge-pending', 'A retention plan is pending; explicitly retry that effect purge before another retention operation');
    if (pending.policyDigest !== policyDigest) throw refused('purge-policy-drift', 'Retention policy changed; preserve the pending manifest for manual resolution');
    return withPurgeWriterLocks(ledger, pending.writers.map(row => row.writer), () => publishPurgePlan(ledger, pending, validatePolicy, true));
  }
  if (options.retry) throw refused('purge-plan-missing', 'There is no pending retention plan to retry');
  const found = await lookupEffect(ledger, id);
  if (!found.found) throw usageError('No records exist for this effect ID', 'effect-not-found');
  const live = found.records.filter(record => record.phase !== 'tombstone');
  const result: PurgeEffectResult = { effectId: id, tombstoned: 0, alreadyTombstoned: found.records.length - live.length, retentionPolicy: EFFECT_RETENTION_POLICY };
  if (!live.length) return result;
  const definitive = found.records.some(record => record.phase === 'completed' || record.phase === 'failed'
    || (record.phase === 'reconciled' && record.verification?.result !== 'unknown')
    || (record.phase === 'tombstone' && (record.tombstone!.originalPhase === 'completed' || record.tombstone!.originalPhase === 'failed')));
  if (!definitive) throw refused('unreconciled-intent', 'An intent without a definitive outcome is never purged; reconcile it first');
  const purgedAt = ledger.now();
  const newest = Math.max(...live.map(record => Date.parse(record.recordedAt)));
  if (Date.parse(purgedAt) - newest < rule.retentionMs) throw refused('retention-not-elapsed', 'The D10 receipt retention period has not elapsed for this effect');

  await ledger.signingPreflight();
  await ensureLedgerDirectories(paths);
  const key = await ledger.signer();
  try {
    const writers = [...new Set(live.map(record => record.writer))].sort();
    return await withPurgeWriterLocks(ledger, writers, async () => {
      // Recheck after lock acquisition so overlapping purge attempts cannot replace a pending plan.
      if (await readPurgePlan(paths)) throw refused('purge-pending', 'A retention plan is already pending');
      const keyring = await readKeyring(paths);
      assertKeyring(keyring, ledger.scope);
      const active = activeKey(keyring);
      if (active.keyid !== key.keyid || !keyValidAt(active, purgedAt)) {
        throw new EffectLedgerError('key-unavailable', 'The loaded signing key is not the active ledger key at this time', 'key-not-active');
      }
      const plan: PurgePlan = { version: 1, effectId: id, policyDigest, legalHold: false, hostDigest: signingHostDigest(ledger),
        keyring, key: { keyid: key.keyid, publicKey: key.publicKey }, result, records: purgeRecordSnapshot(found.records), writers: [], completed: [], digest: '' };
      let size = 0;
      for (const writer of writers) {
        const raw = await readFile(segmentFile(paths, writer));
        size += raw.length;
        if (size > PURGE_PLAN_LIMIT) throw refused('purge-plan-too-large', 'Purge exceeds the 16 MiB staging limit');
        const segment = await readWriterSegment(paths, writer);
        if (!segment || segment.torn) throw integrityError('segment-torn');
        let previous: string | null = null;
        const lines: string[] = [];
        for (const read of segment.lines) {
          if (!read.decoded) throw integrityError(read.failure!);
          const failures = lineFailures(keyring, ledger.scope, writer, read.index, read.decoded, previous);
          if (failures.length) throw integrityError(failures[0]);
          previous = read.decoded.line.recordHash;
          const original = read.decoded.statement;
          if (original.predicate.effectId !== id || original.predicate.phase === 'tombstone') { lines.push(read.text); continue; }
          if (Date.parse(purgedAt) - Date.parse(original.predicate.recordedAt) < rule.retentionMs) throw refused('retention-not-elapsed', 'A record added during purge has not elapsed its retention period');
          const { target: _target, context: _context, verification: _verification, failure: _failure, authorizationGrant: _grant, ...kept } = original.predicate;
          const predicate: EffectPredicate = {
            ...kept, schemaVersion: RECORD_SCHEMA_VERSION, phase: 'tombstone', tombstone: {
              originalRecordHash: read.decoded.line.recordHash,
              originalKeyid: read.decoded.line.envelope.signatures[0].keyid,
              originalPhase: original.predicate.phase as Exclude<EffectPredicate['phase'], 'tombstone'>,
              purgedAt, retentionPolicy: EFFECT_RETENTION_POLICY,
            },
          };
          const statement: EffectStatement = { _type: IN_TOTO_STATEMENT_TYPE,
            subject: [{ name: `aiwg-effect:${id}`, digest: structuredClone(original.subject[0].digest) }],
            predicateType: EFFECT_PREDICATE_TYPE, predicate };
          const line = await signSegmentLine(statement, key, read.decoded.line.recordHash, active);
          await assertSigningState(ledger, keyring, key);
          lines.push(JSON.stringify(line));
          result.tombstoned += 1;
        }
        const contents = lines.map(line => `${line}\n`).join('');
        size += Buffer.byteLength(contents);
        if (size > PURGE_PLAN_LIMIT) throw refused('purge-plan-too-large', 'Purge exceeds the 16 MiB staging limit');
        plan.writers.push({ writer, oldDigest: sha256Digest(raw), newDigest: sha256Digest(contents), contents, originalContents: raw.toString('utf8') });
      }
      plan.digest = purgePlanDigest(plan);
      try {
        const published = await publishPurgePlan(ledger, plan, validatePolicy);
        markSourceRecorded(key); return published;
      } catch (error) {
        if (error instanceof EffectLedgerError && error.code === 'purge-partial') markSourceRecorded(key);
        throw error;
      }
    });
  } finally { await key.dispose(); }
}
