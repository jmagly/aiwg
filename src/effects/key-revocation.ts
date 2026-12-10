// Effect revocations live in the existing signed trust root's revocations array.
import type { ArtifactRevocation } from '../security/artifact-trust.js';

export interface EffectKeyRevocation extends ArtifactRevocation {
  schemaVersion: 'aiwg.effect.key-revocation.v1';
  keyId: string;
}

/** Effective revocation rejects later signatures; compromise rejects the inclusive interval. */
export function effectKeyRevokedAt(revocation: ArtifactRevocation, signedAt: string, now: string): boolean {
  const at = Date.parse(signedAt);
  const effective = Date.parse(revocation.effectiveAt);
  if (Date.parse(now) < effective) return false;
  const from = Date.parse(revocation.compromisedFrom ?? revocation.effectiveAt);
  const until = revocation.compromisedUntil ? Date.parse(revocation.compromisedUntil) : Infinity;
  return at >= effective || (at >= from && at <= until);
}
