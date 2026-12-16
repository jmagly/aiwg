import { archivedHistory } from './archive-history.js';
// Retained archive denials are immutable and apply independently of a replacement trust root.
import { projectControlPath } from '../../config/project-artifacts.js';
import { publicKeyFingerprint, canonicalJson, type ArtifactTrustRoot } from '../../security/artifact-trust.js';
import { byteDigest } from './inventory.js';
import { dirname } from 'node:path';
import { accountPaths, checkedAncestors, checkedFile } from './files.mjs';
import { validateShape } from './schema.mjs';
import { parsePublicJson } from '../../security/trust-public-io.js';
import type { HostProject, HostArchivedApprovals } from './schema-types.js';
export function archivedApprovals(project: HostProject, archive: HostProject['archivedTrust'][number]): HostArchivedApprovals {
  if (!archive.approvalHistoryDigest) throw new Error('ARCHIVED_APPROVAL_HISTORY_REQUIRED');
  const path = projectControlPath(project.workspace.path, 'security/trust-archive', archive.archiveId, 'approval-history.json');
  checkedAncestors(dirname(path), accountPaths().account.uid, dirname(path));
  const bytes = checkedFile(path, accountPaths().account.uid, 32 * 1024 * 1024);
  if (byteDigest(bytes) !== archive.approvalHistoryDigest) throw new Error('ARCHIVED_APPROVAL_HISTORY_INVALID');
  return validateShape<HostArchivedApprovals>('archivedApprovals', parsePublicJson(bytes));
}
export function assertArchiveIntact(project: HostProject): void {
  for (const archive of project.archivedTrust) {
    if (project.acceptedRoot && project.acceptedRoot.version <= archivedHistory(archive).highestRootVersion) throw new Error('ARCHIVED_ROOT_VERSION_FLOOR');
    archivedApprovals(project, archive);
    for (const entry of archive.discoveredFiles ?? []) {
      const path = projectControlPath(project.workspace.path, 'security/trust-archive', archive.archiveId, entry.archiveName);
      if (byteDigest(checkedFile(path, accountPaths().account.uid, 32 * 1024 * 1024)) !== entry.digest) throw new Error('ARCHIVED_DISCOVERY_INVALID');
    }
  }
  for (const archive of project.archivedTrust) for (const [name, digest] of [['artifact-trust-root.json', archive.rootDigest], ['artifact-trust-state.json', archive.stateDigest]] as const) {
    const path = projectControlPath(project.workspace.path, 'security/trust-archive', archive.archiveId, name);
    let bytes: Buffer | null = null;
    try {
      checkedAncestors(dirname(path), accountPaths().account.uid, dirname(path));
      bytes = checkedFile(path, accountPaths().account.uid, 32 * 1024 * 1024);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if ((bytes ? byteDigest(bytes) : null) !== digest) throw new Error(`ARCHIVED_TRUST_HISTORY_INVALID: ${path}`);
  }
}
export function assertReplacementHistory(project: HostProject, root: ArtifactTrustRoot): void {
  assertArchiveIntact(project);
  const active = new Set([root.signed.root, ...root.signed.delegations].flatMap(d => d.keyIds));
  for (const archive of project.archivedTrust) {
    const h = archivedHistory(archive);
    if (h.approvalCutoff) {
      const namespace = `${archive.archiveId.replace(/^tx-/, '')}:`;
      if (root.signed.identities.some(identity => active.has(identity.id) && !identity.id.startsWith(namespace))
        || root.signed.delegations.some(delegation => !delegation.id.startsWith(namespace))) throw new Error(`ARCHIVED_FRESH_NAMESPACE_REQUIRED: ${namespace}`);
    }
    if (root.signed.version <= h.highestRootVersion) throw new Error('ARCHIVED_ROOT_VERSION_FLOOR');
    for (const revocation of h.revocations) {
      if (!root.signed.revocations.some(r => canonicalJson(r) === canonicalJson(revocation))) throw new Error('ARCHIVED_REVOCATION_REQUIRED');
      if (!h.identities.some(i => i.identityId === revocation.identityId && i.spkiSha256) && !revocation.keyId) throw new Error('ARCHIVED_REVOCATION_BINDING_UNRESOLVED');
    }
    for (const identity of root.signed.identities) {
      const known = h.identities.find(i => i.identityId === identity.id);
      const spki = identity.kind === 'public-key' ? `sha256:${publicKeyFingerprint(identity.publicKey)}` : null;
      if (known && (known.spkiSha256 !== spki || known.identityDigest !== byteDigest(Buffer.from(canonicalJson(identity))))) throw new Error('ARCHIVED_IDENTITY_REBIND_REFUSED');
      if (active.has(identity.id) && (h.blockedSpkis.includes(spki ?? '') || h.revocations.some(r => r.identityId === identity.id))) throw new Error('ARCHIVED_AUTHORITY_DENIED');
      if (h.approvalCutoff && active.has(identity.id) && h.identities.some(i => i.identityId === identity.id || i.spkiSha256 === spki)) throw new Error('ARCHIVED_FRESH_IDENTITY_REQUIRED');
    }
    if (h.approvalCutoff && root.signed.delegations.some(d => h.delegationIds.includes(d.id))) throw new Error('ARCHIVED_FRESH_DELEGATION_REQUIRED');
  }
}
export function archivedApprovalFailure(project: HostProject, principal: string | undefined, keyId: string, createdAt: string, recordedAt: string): string | null {
  assertArchiveIntact(project);
  for (const archive of project.archivedTrust) {
    const h = archivedHistory(archive);
    if (h.blockedSpkis.includes(keyId) || h.revocations.some(r => r.keyId === keyId || principal !== undefined && r.identityId === principal)) return 'archived-authority-denied';
    if (h.approvalCutoff && (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(recordedAt))
      || Date.parse(createdAt) <= Date.parse(h.approvalCutoff) || Date.parse(recordedAt) <= Date.parse(h.approvalCutoff))) return 'archived-approval-cutoff';
  }
  return null;
}
