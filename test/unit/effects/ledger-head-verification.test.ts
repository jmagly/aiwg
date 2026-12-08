/** Appends must authenticate the writer's head before extending it (#4870). */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalJson } from '../../../src/security/artifact-trust.js';
import { EffectLedgerError, recordIntent, verifyLedger, type EffectSegmentLine } from '../../../src/effects/index.js';
import { decodeSegmentLine, recordHashFor } from '../../../src/effects/records.js';
import { comment, harness, type Harness } from './helpers.js';

let h: Harness;
beforeEach(() => { h = harness(); });
afterEach(() => h.cleanup());

describe('segment head verification before append', () => {
  it.each([
    { name: 'altered canonical payload', mutation: 'payload', reason: 'record-hash-mismatch' },
    { name: 'mismatched recordHash', mutation: 'hash', reason: 'record-hash-mismatch' },
    { name: 'bad signature', mutation: 'signature', reason: 'signature-invalid' },
    { name: 'altered payload with recomputed hash', mutation: 'payload-and-hash', reason: 'signature-invalid' },
  ])('refuses a head with $name without changing the segment or index', async ({ mutation, reason }) => {
    const ledger = h.ledger();
    await recordIntent(ledger, comment(1));
    const paths = ledger.paths();
    const file = join(paths.segments, 'writer-a.jsonl');
    const line: EffectSegmentLine = JSON.parse(readFileSync(file, 'utf8'));
    if (mutation.startsWith('payload')) {
      const decoded = decodeSegmentLine(JSON.stringify(line));
      if ('failure' in decoded) throw new Error(decoded.failure);
      decoded.statement.predicate.payloadDigest = `sha256:${'0'.repeat(64)}`;
      const payload = Buffer.from(canonicalJson(decoded.statement));
      line.envelope.payload = payload.toString('base64');
      if (mutation === 'payload-and-hash') line.recordHash = recordHashFor(payload);
    } else if (mutation === 'hash') {
      line.recordHash = `sha256:${'0'.repeat(64)}`;
    } else {
      const signature = Buffer.from(line.envelope.signatures[0].sig, 'base64');
      signature[0] ^= 1;
      line.envelope.signatures[0].sig = signature.toString('base64');
    }
    writeFileSync(file, `${JSON.stringify(line)}\n`);
    // All fixtures still decode: the defect is authentication, not malformed JSON.
    expect(decodeSegmentLine(readFileSync(file, 'utf8'))).not.toHaveProperty('failure');
    const verification = await verifyLedger(ledger);
    expect(verification.ok).toBe(false);
    expect(verification.failures).toContainEqual(expect.objectContaining({ reason }));
    if (mutation.startsWith('payload')) {
      expect(verification.failures).toContainEqual(expect.objectContaining({ reason: 'signature-invalid' }));
    }
    const before = readFileSync(file);
    const indexBefore = readdirSync(paths.index).sort();
    const error = await recordIntent(ledger, comment(2)).then(() => null, (caught: unknown) => caught);
    // Check preservation even on the unfixed implementation, before the error assertions.
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(paths.index).sort()).toEqual(indexBefore);
    expect(error).toBeInstanceOf(EffectLedgerError);
    expect(error).toMatchObject({ code: 'integrity', exitCode: 6, reason, message: expect.stringContaining('run verify') });
  });
});
