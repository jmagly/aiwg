// Authenticate a committed pending append against current history before crash recovery publishes it.
import { integrityError } from './errors.js';
import { assertKeyring } from './keyring.js';
import { lineFailures, readKeyring, segmentHead } from './reader.js';
import { decodeSegmentLine } from './records.js';
import { appendSegmentLine, clearPending, readIndexEntry, readPending, type LedgerPaths } from './store.js';
import type { EffectScope } from './types.js';

export async function repairPending(paths: LedgerPaths, writer: string, scope: EffectScope): Promise<void> {
  const pending = await readPending(paths, writer);
  if (!pending) return;
  // Only a genuinely absent entry (null) means uncommitted; malformed or unreadable index state refuses.
  const entry = await readIndexEntry(paths, pending.indexName);
  // A different writer won the claim: this writer never committed its pending line.
  if (!entry || entry.writer !== writer) { await clearPending(paths, writer); return; }
  const current = await readKeyring(paths);
  assertKeyring(current, scope);
  const head = await segmentHead(paths, writer, current, scope);
  const decoded = decodeSegmentLine(JSON.stringify(pending.line));
  if ('failure' in decoded) throw integrityError(`pending-line-${decoded.failure}`);
  // An already appended line only needs cleanup after interrupted pending removal.
  if (head.count === decoded.line.seq + 1 && head.hash === decoded.line.recordHash) {
    await clearPending(paths, writer); return;
  }
  const failures = lineFailures(current, scope, writer, head.count, decoded, head.hash);
  if (entry.recordHash !== decoded.line.recordHash || entry.writer !== writer || entry.seq !== decoded.line.seq) failures.push('index-segment-mismatch');
  if (failures.length) throw integrityError(`pending-line-${failures[0]}`, 'Pending append failed current ledger validation; preserve the index and pending evidence');
  await appendSegmentLine(paths, writer, decoded.line);
  await clearPending(paths, writer);
}
