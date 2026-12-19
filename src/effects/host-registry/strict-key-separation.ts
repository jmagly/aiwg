// Compare strict approval identities with all registered routine history and emergency authority.
import { publicKeyFingerprint, type ArtifactTrustRoot } from '../../security/artifact-trust.js';
import { assertKeyring } from '../keyring.js';
import { routineHistorySpkis } from './schema-routine-history.mjs';
import type { HostProject, HostProvider, HostRegistry, HostTier } from './schema-types.js';

export function assertStrictKeySeparation(registry: HostRegistry, approval: HostProvider, tier: HostTier, root: ArtifactTrustRoot): void {
  const fingerprint = publicKeyFingerprint(approval.publicSpkiDer);
  const approvalRefs = new Set(registry.projects.flatMap(project => [...project.approvals, ...project.retiredApprovals]
    .filter(tuple => tuple.mode === 'independent').map(tuple => tuple.providerRef)));
  const routineRefs = new Set(registry.projects.flatMap(project => Object.values(project.routine).map(binding => binding!.providerRef)));
  // Unbound providers may be old routine sources; only known independent approval sources are excluded.
  const routine = registry.providers.filter(provider => routineRefs.has(provider.id)
    || provider.id !== approval.id && !approvalRefs.has(provider.id)).map(provider => publicKeyFingerprint(provider.publicSpkiDer));
  if (routine.includes(fingerprint)) throw new Error('DISTINCT_APPROVAL_KEY_REQUIRED');
  routine.push(...routineHistorySpkis(registry, assertKeyring).map(spki => publicKeyFingerprint(spki)));
  if (routine.includes(fingerprint)) throw new Error('DISTINCT_APPROVAL_KEY_REQUIRED');
  const conflict = registry.projects.flatMap(project => [...project.approvals, ...project.retiredApprovals])
    .some(tuple => tuple.mode === 'independent' && (tuple.tier === 'break-glass') !== (tier === 'break-glass') && publicKeyFingerprint(tuple.publicSpkiDer) === fingerprint);
  if (conflict) throw new Error('DISTINCT_BREAK_GLASS_KEY_REQUIRED');
  assertEmergencyRootSeparation(registry, root, tier === 'break-glass' ? [approval.publicSpkiDer] : []);
}
export function assertEmergencyRootSeparation(registry: HostRegistry, root: ArtifactTrustRoot, proposed: string[] = []): void {
  const emergencyKeys = [...proposed, ...registry.projects.flatMap(project => [...project.approvals, ...project.retiredApprovals])
    .filter(tuple => tuple.mode === 'independent' && tuple.tier === 'break-glass').map(tuple => tuple.publicSpkiDer)].map(spki => publicKeyFingerprint(spki));
  if (root.signed.identities.some(identity => root.signed.root.keyIds.includes(identity.id)
    && identity.kind === 'public-key' && emergencyKeys.includes(publicKeyFingerprint(identity.publicKey)))) throw new Error('DISTINCT_BREAK_GLASS_KEY_REQUIRED');
}

/**
 * Issuance requires its own keyring history and also compares every other project's readable history,
 * so a project registered after enrollment cannot reuse the approval key as a routine key. Damage in an
 * unrelated project is skipped here (enrollment and commit already refuse it), so it cannot stop issuance.
 */
export function assertIssuingRoutineSeparation(project: HostProject, approvalSpki: string, others: HostProject[] = []): void {
  const fingerprint = publicKeyFingerprint(approvalSpki);
  const matches = (candidate: HostProject) => routineHistorySpkis({ projects: [candidate] }, assertKeyring).some(spki => publicKeyFingerprint(spki) === fingerprint);
  if (matches(project)) throw new Error('DISTINCT_APPROVAL_KEY_REQUIRED');
  for (const other of others) {
    if (other.id === project.id) continue;
    let found = false;
    try { found = matches(other); } catch { continue; }
    if (found) throw new Error('DISTINCT_APPROVAL_KEY_REQUIRED');
  }
}
