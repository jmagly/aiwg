// Repin review exposes every delegation change while preserving existing approval tuples.
import { escapePublicText } from './trust-authoring-report.js';
import { canonicalJson, type ArtifactTrustRoot } from './artifact-trust.js';
export function delegationReapprovals(previous: ArtifactTrustRoot, candidate: ArtifactTrustRoot) {
  const before = new Map(previous.signed.delegations.map(d => [d.id, d]));
  const after = new Map(candidate.signed.delegations.map(d => [d.id, d]));
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap(id => {
    const old = before.get(id) ?? null, next = after.get(id) ?? null;
    const change = old === null ? 'added' : next === null ? 'removed' : 'changed';
    return canonicalJson(old) === canonicalJson(next) ? [] : [{ delegationId: id,
      reason: old === null ? 'delegation-added' as const : next === null ? 'delegation-removed' as const : 'delegation-changed' as const,
      review: escapePublicText(`${id}: ${change}; before ${canonicalJson(old)}; after ${canonicalJson(next)}`) }];
  });
}
export function changedDelegations(previous: ArtifactTrustRoot, candidate: ArtifactTrustRoot): string[] {
  return delegationReapprovals(previous, candidate).map(change => change.review);
}
