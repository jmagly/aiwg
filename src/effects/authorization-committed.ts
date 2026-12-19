// A verified exclusive claim is the grant commit point even if append or derived-index cleanup fails.
import { readdir } from 'node:fs/promises';
import { readIndexEntry, readPending } from './store.js';
import { readKeyring, segmentHead, lineFailures } from './reader.js';
import { assertKeyring } from './keyring.js';
import { decodeSegmentLine, receiptFromLine } from './records.js';
import type { EffectLedger, EffectReceipt } from './ledger.js';
export async function claimedNativeGrant(ledger: EffectLedger, grantId: string, sessionId: string, event: string): Promise<EffectReceipt | null> {
  const paths = ledger.paths();
  let names: string[];
  try { names = await readdir(paths.segments); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  for (const name of names.filter(name => name.endsWith('.pending')).sort()) {
    const writer = name.slice(0, -8), pending = await readPending(paths, writer);
    if (!pending) continue;
    const decoded = decodeSegmentLine(JSON.stringify(pending.line));
    if ('failure' in decoded) continue;
    const p = decoded.statement.predicate, g = p.authorizationGrant;
    if (p.phase !== 'intent' || g?.apiVersion !== 'authorization-grant.aiwg.io/v3' || g.grantId !== grantId
      || g.provenance.sessionId !== sessionId || g.provenance.nativeEventRef !== event) continue;
    const entry = await readIndexEntry(paths, pending.indexName);
    if (!entry || entry.writer !== writer || entry.seq !== decoded.line.seq || entry.recordHash !== decoded.line.recordHash
      || entry.effectId !== p.effectId || entry.payloadDigest !== p.payloadDigest || entry.role !== 'intent') continue;
    const ring = await readKeyring(paths); assertKeyring(ring, ledger.scope);
    const head = await segmentHead(paths, writer, ring, ledger.scope);
    if (head.count === decoded.line.seq + 1 && head.hash === decoded.line.recordHash) return receiptFromLine(decoded.line, p);
    if (lineFailures(ring, ledger.scope, writer, head.count, decoded, head.hash).length) continue;
    return receiptFromLine(decoded.line, p);
  }
  return null;
}
