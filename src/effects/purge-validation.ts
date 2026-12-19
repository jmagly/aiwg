// Rebuild retention replacements from authenticated segment preimages rather than manifest assertions.
import { canonicalJson } from '../security/artifact-trust.js';
import { integrityError } from './errors.js';
import { sha256Digest } from './identity.js';
import type { PurgeEffectResult } from './lifecycle.js';
import type { PurgePlan, PurgeWriterPlan } from './purge-progress.js';
import { lineFailures } from './reader.js';
import { decodeSegmentLine } from './records.js';
import type { EffectKeyring } from './types.js';
import { EFFECT_PREDICATE_TYPE, RECORD_SCHEMA_VERSION } from './types.js';

export function validatePurgeWriter(plan: PurgePlan, row: PurgeWriterPlan, current: string, ring: EffectKeyring): Pick<PurgeEffectResult, 'tombstoned' | 'alreadyTombstoned'> {
  const refuse = (reason = 'purge-plan-replacement'): never => { throw integrityError(reason); };
  const changed = sha256Digest(current) === row.newDigest;
  const original = changed ? row.originalContents : current;
  if (typeof original !== 'string' || sha256Digest(original) !== row.oldDigest || !original.endsWith('\n')) refuse('purge-preimage-drift');
  const before = original.slice(0, -1).split('\n'), after = row.contents.slice(0, -1).split('\n');
  if (before.length !== after.length) refuse();
  const key = ring.keys.find(key => key.keyid === plan.key.keyid && key.publicKey === plan.key.publicKey);
  if (!key) refuse('purge-plan-key');
  let previous: string | null = null, tombstoned = 0, alreadyTombstoned = 0;
  for (let index = 0; index < before.length; index++) {
    const source = decodeSegmentLine(before[index]), staged = decodeSegmentLine(after[index]);
    if ('failure' in source || 'failure' in staged) return refuse('purge-plan-signature');
    if (lineFailures(ring, ring.scope, row.writer, index, source, previous).length) refuse('purge-plan-preimage');
    if (lineFailures(ring, ring.scope, row.writer, index, staged, previous).length) refuse('purge-plan-signature');
    const original = source.statement, replacement = staged.statement;
    const predicate = original.predicate;
    if (predicate.effectId !== plan.effectId || predicate.phase === 'tombstone') {
      if (before[index] !== after[index]) refuse();
      if (predicate.effectId === plan.effectId) alreadyTombstoned++;
    } else {
      const { target: _target, context: _context, verification: _verification, failure: _failure, authorizationGrant: _grant, ...kept } = predicate;
      const expected = { ...original, predicateType: EFFECT_PREDICATE_TYPE, subject: [{ name: `aiwg-effect:${plan.effectId}`, digest: original.subject[0].digest }],
        predicate: { ...kept, schemaVersion: RECORD_SCHEMA_VERSION, phase: 'tombstone', tombstone: {
          originalRecordHash: source.line.recordHash, originalKeyid: source.line.envelope.signatures[0].keyid,
          originalPhase: predicate.phase, purgedAt: replacement.predicate.tombstone?.purgedAt,
          retentionPolicy: 'decision-lifecycle/v1#receipt',
        } } };
      if (canonicalJson(expected) !== canonicalJson(replacement) || staged.line.recordHash !== source.line.recordHash
        || staged.line.seq !== source.line.seq || staged.line.envelope.signatures.some(signature => signature.keyid !== key!.keyid)) refuse();
      tombstoned++;
    }
    previous = source.line.recordHash;
  }
  return { tombstoned, alreadyTombstoned };
}
