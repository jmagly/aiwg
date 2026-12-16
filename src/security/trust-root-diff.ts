// Classify the only root update allowed to bypass ordinary administrative authorization.
import { canonicalJson, validateTrustRoot, type ArtifactTrustRoot } from './artifact-trust.js';

export function isPureRevocationAppend(current: ArtifactTrustRoot, next: ArtifactTrustRoot): boolean {
  validateTrustRoot(current);
  validateTrustRoot(next);
  const { version: oldVersion, issuedAt: oldIssued, revocations: oldRevocations, ...before } = current.signed;
  const { version, issuedAt, revocations, ...after } = next.signed;
  return version === oldVersion + 1 && Date.parse(issuedAt) >= Date.parse(oldIssued)
    && canonicalJson(before) === canonicalJson(after) && revocations.length > oldRevocations.length
    && oldRevocations.every((entry, index) => canonicalJson(entry) === canonicalJson(revocations[index]));
}
