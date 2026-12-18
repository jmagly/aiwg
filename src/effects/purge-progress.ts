// Persist and resume verified retention replacements using the existing protected-file store.
import { constants } from 'node:fs';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalJson } from '../security/artifact-trust.js';
import { publishExclusive, syncDirectory } from '../storage/protected-files.js';
import { EffectLedgerError, integrityError } from './errors.js';
import { assertEffectId, assertWriterId, sha256Digest } from './identity.js';
import { assertKeyring } from './keyring.js';
import type { LedgerPublicIdentity } from './keys.js';
import type { EffectLedger } from './ledger.js';
import type { PurgeEffectResult } from './lifecycle.js';
import { lookupEffect, readKeyring, type EffectRecordSummary } from './reader.js';
import { validatePurgeWriter } from './purge-validation.js';
import { assertSigningState, signingHostDigest } from './signing-state.js';
import { replaceFile, segmentFile, withLedgerLock, type LedgerPaths } from './store.js';
import type { EffectKeyring } from './types.js';

export const PURGE_PLAN_LIMIT = 16 * 1024 * 1024;
export interface PurgeWriterPlan { writer: string; oldDigest: string; newDigest: string; contents: string; originalContents: string }
export interface PurgePlan {
  version: 1;
  effectId: string;
  policyDigest: string;
  legalHold: false;
  hostDigest: string | null;
  keyring: EffectKeyring;
  key: LedgerPublicIdentity;
  result: PurgeEffectResult;
  records: Array<Pick<EffectRecordSummary, 'writer' | 'seq' | 'recordHash'>>;
  writers: PurgeWriterPlan[];
  completed: string[];
  digest: string;
}
const planFile = (paths: LedgerPaths) => join(paths.root, 'retention.json');
export function purgeRecordSnapshot(records: EffectRecordSummary[]): PurgePlan['records'] {
  return records.map(({ writer, seq, recordHash }) => ({ writer, seq, recordHash }))
    .sort((a, b) => a.writer < b.writer ? -1 : a.writer > b.writer ? 1 : a.seq - b.seq);
}
export function purgePlanDigest(plan: Omit<PurgePlan, 'digest'>): string {
  const { completed: _completed, digest: _digest, ...body } = plan as PurgePlan;
  return sha256Digest(canonicalJson(body));
}
export async function persistPurgePlan(paths: LedgerPaths, plan: PurgePlan, initial = false): Promise<void> {
  const raw = `${canonicalJson(plan)}\n`;
  if (Buffer.byteLength(raw) > PURGE_PLAN_LIMIT) throw integrityError('purge-plan-too-large');
  if (initial) {
    if (!(await publishExclusive(paths.root, planFile(paths), raw, 'retention'))) throw integrityError('purge-pending');
  } else await replaceFile(paths.root, planFile(paths), raw);
}
export async function readPurgePlan(paths: LedgerPaths): Promise<PurgePlan | null> {
  let handle;
  try { handle = await open(planFile(paths), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw integrityError('purge-plan-permissions');
  }
  let plan: PurgePlan;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid?.() || stat.size > PURGE_PLAN_LIMIT) throw integrityError('purge-plan-permissions');
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0, count: number;
    do { count = (await handle.read(bytes, length, bytes.length - length, null)).bytesRead; length += count; }
    while (count && length < bytes.length);
    if (length > stat.size) throw integrityError('purge-plan-changed');
    try { plan = JSON.parse(bytes.subarray(0, length).toString('utf8')); }
    catch { throw integrityError('purge-plan-malformed'); }
  } finally { await handle.close(); }
  if (!plan || typeof plan !== 'object') throw integrityError('purge-plan-malformed');
  const { digest, ...body } = plan;
  if (plan.version !== 1 || plan.legalHold !== false || !Array.isArray(plan.records) || !Array.isArray(plan.writers) || !plan.writers.length || !Array.isArray(plan.completed)
    || purgePlanDigest(body) !== digest) throw integrityError('purge-plan-malformed');
  assertEffectId(plan.effectId);
  assertKeyring(plan.keyring);
  const writers = plan.writers.map(row => row.writer);
  if (new Set(writers).size !== writers.length || canonicalJson([...writers].sort()) !== canonicalJson(writers)
    || new Set(plan.completed).size !== plan.completed.length || plan.completed.some(writer => !writers.includes(writer))) throw integrityError('purge-plan-malformed');
  for (const row of plan.writers) {
    assertWriterId(row.writer);
    if (!/^sha256:[a-f0-9]{64}$/.test(row.oldDigest) || typeof row.contents !== 'string' || typeof row.originalContents !== 'string' || sha256Digest(row.originalContents) !== row.oldDigest
      || sha256Digest(row.contents) !== row.newDigest || !row.contents.endsWith('\n')) throw integrityError('purge-plan-malformed');
  }
  return plan;
}

export function withPurgeWriterLocks<T>(ledger: EffectLedger, writers: string[], work: () => Promise<T>): Promise<T> {
  const next = (index: number): Promise<T> => index === writers.length ? work()
    : withLedgerLock(ledger.paths(), `writer-${writers[index]}`, ledger.lockTimeoutMs, () => next(index + 1));
  return next(0);
}
async function writerStates(paths: LedgerPaths, plan: PurgePlan): Promise<{ changed: string[]; pending: string[]; drift: string[] }> {
  const changed: string[] = [], pending: string[] = [], drift: string[] = [];
  for (const row of plan.writers) {
    const digest = await readFile(segmentFile(paths, row.writer)).then(sha256Digest, () => null);
    if (digest === row.newDigest) changed.push(row.writer);
    else if (digest === row.oldDigest && !plan.completed.includes(row.writer)) pending.push(row.writer);
    else drift.push(row.writer);
  }
  return { changed, pending, drift };
}
export class PurgePartialError extends EffectLedgerError {
  constructor(readonly changed: string[], readonly pending: string[], readonly drift: string[] = []) {
    super('purge-partial', `Purge partially published; changed: ${changed.join(', ') || 'none'}; pending: ${pending.join(', ') || 'none'}; drift: ${drift.join(', ') || 'none'}. Explicit purge retry is required; preserve the retention manifest.`, 'purge-partial');
  }
  override toJSON() { return { ...super.toJSON(), changed: this.changed, pending: this.pending, drift: this.drift }; }
}

/** Caller holds every affected writer lock; a retry never loads or calls a signer. */
export async function publishPurgePlan(ledger: EffectLedger, plan: PurgePlan, validatePolicy: () => void, resume = false): Promise<PurgeEffectResult> {
  const paths = ledger.paths();
  let sourceDrift: string[] = [];
  const check = async () => {
    validatePolicy();
    const records = purgeRecordSnapshot((await lookupEffect(ledger, plan.effectId)).records);
    if (canonicalJson(records) !== canonicalJson(plan.records)) {
      const before = new Set(plan.records.map(row => canonicalJson(row))), after = new Set(records.map(row => canonicalJson(row)));
      sourceDrift = [...new Set([...records.filter(row => !before.has(canonicalJson(row))),
        ...plan.records.filter(row => !after.has(canonicalJson(row)))].map(row => row.writer))].sort();
      throw integrityError('purge-source-drift', `Retention snapshot changed at writers: ${sourceDrift.join(', ')}`);
    }
    await assertSigningState(ledger, plan.keyring, plan.key);
    if (signingHostDigest(ledger) !== plan.hostDigest) throw integrityError('purge-host-drift');
  };
  const fail = async (error: unknown = integrityError('purge-preimage-drift')): Promise<never> => {
    const state = await writerStates(paths, plan);
    // A writer recorded as completed stays partial evidence even if later appends moved it off newDigest.
    if (!state.changed.length && !plan.completed.length) {
      const pending = await readPurgePlan(paths).catch(() => null);
      if (pending?.digest === plan.digest) {
        // Keep refused plans as evidence instead of deleting them; only the active name blocks retention.
        await rename(planFile(paths), join(paths.root, `retention.rejected-${plan.digest.replace(/^sha256:/, '').slice(0, 16)}.json`));
        await syncDirectory(paths.root);
      }
      if (error instanceof EffectLedgerError) throw error;
      throw new EffectLedgerError('purge-refused', 'Purge publication failed before any writer changed', 'purge-publish-refused');
    }
    const changed = [...new Set([...state.changed, ...plan.completed])].sort();
    throw new PurgePartialError(changed, [...new Set([...state.pending, ...state.drift])].filter(writer => !changed.includes(writer)).sort(), [...new Set([...state.drift, ...sourceDrift])].sort());
  };
  const state = await writerStates(paths, plan);
  if (state.drift.length) return fail();
  let result: PurgeEffectResult;
  try {
    await check();
    const ring = await readKeyring(paths);
    assertKeyring(ring, ledger.scope);
    const records = (await lookupEffect(ledger, plan.effectId)).records;
    const writers = new Set(plan.writers.map(row => row.writer));
    if (records.some(record => record.phase !== 'tombstone' && !writers.has(record.writer))) throw integrityError('purge-plan-writers');
    result = { effectId: plan.effectId, tombstoned: 0, alreadyTombstoned: records.filter(record => record.phase === 'tombstone' && !writers.has(record.writer)).length, retentionPolicy: 'decision-lifecycle/v1#receipt' };
    for (const row of plan.writers) {
      const counts = validatePurgeWriter(plan, row, await readFile(segmentFile(paths, row.writer), 'utf8'), ring);
      result.tombstoned += counts.tombstoned;
      result.alreadyTombstoned += counts.alreadyTombstoned;
    }
  } catch (error) { return fail(error); }
  if (!resume && state.changed.length) throw integrityError('purge-preimage-drift');
  // All verified replacements are durable before the first segment replacement.
  try {
    if (!resume) await persistPurgePlan(paths, plan, true);
    for (const row of plan.writers) {
      await check();
      const digest = sha256Digest(await readFile(segmentFile(paths, row.writer)));
      if (digest === row.newDigest) {
        // Re-establish directory durability after an interrupted rename/fsync.
        await syncDirectory(paths.segments);
      } else {
        if (digest !== row.oldDigest || plan.completed.includes(row.writer)) return fail();
        await check();
        await replaceFile(paths.segments, segmentFile(paths, row.writer), row.contents);
      }
      if (!plan.completed.includes(row.writer)) plan.completed.push(row.writer);
      await persistPurgePlan(paths, plan);
    }
    await check();
    await rm(planFile(paths));
    await syncDirectory(paths.root);
  } catch (error) { return fail(error); }
  return result;
}
