// Portable inclusion verification for the ledger's existing signed writer hash chains.
import { lineFailures } from './reader.js';
import { decodeSegmentLine, type DecodedLine } from './records.js';
import type { EffectCheckpoint, EffectKeyring, EffectSegmentLine } from './types.js';

export interface CheckpointInclusion {
  segments: Array<{ writer: string; lines: EffectSegmentLine[] }>;
}

/** Complete checkpoint prefixes prove inclusion and prevent selective omission of revocations. */
export function verifyCheckpointInclusion(checkpoint: EffectCheckpoint, keyring: EffectKeyring,
  proof: CheckpointInclusion): DecodedLine[] {
  if (proof.segments.length !== checkpoint.writers.length) throw new Error('checkpoint-writer-count');
  const records: DecodedLine[] = [];
  for (const [position, head] of checkpoint.writers.entries()) {
    const segment = proof.segments[position];
    if (segment.writer !== head.writer || segment.lines.length !== head.count) throw new Error('checkpoint-segment-count');
    let previous: string | null = null;
    for (const [index, line] of segment.lines.entries()) {
      const decoded = decodeSegmentLine(JSON.stringify(line));
      if ('failure' in decoded) throw new Error(decoded.failure);
      const failures = lineFailures(keyring, checkpoint.scope, head.writer, index, decoded, previous);
      if (failures.length) throw new Error(failures[0]);
      // Tombstones retain an original hash, so cannot prove the original authorization payload.
      if (decoded.statement.predicate.phase === 'tombstone') throw new Error('authorization-history-purged');
      previous = line.recordHash;
      records.push(decoded);
    }
    if (previous !== head.headHash) throw new Error('checkpoint-head-mismatch');
  }
  return records;
}
