// Digest-bound accepted snapshots let whole-registry validation compare emergency keys to root authority.
import { createHash, createPublicKey } from 'node:crypto';
import { join } from 'node:path';
import { accountPaths, checkedFile, digest, missing } from './files.mjs';
import { parseProtectedJson } from './json.mjs';
const fingerprint = spki => createHash('sha256').update(createPublicKey(spki.includes('-----BEGIN') ? spki
  : { key: Buffer.from(spki, 'base64'), type: 'spki', format: 'der' }).export({ type: 'spki', format: 'der' })).digest('hex');
export function emergencyRootCollision(registry) {
  const emergency = new Set(registry.projects.flatMap(project => [...project.approvals, ...project.retiredApprovals])
    .filter(approval => approval.mode === 'independent' && approval.tier === 'break-glass').map(approval => fingerprint(approval.publicSpkiDer)));
  if (!emergency.size) return false;
  const paths = accountPaths();
  for (const project of registry.projects) {
    if (!project.acceptedRoot) continue;
    let bytes;
    try { bytes = checkedFile(join(paths.security, 'roots', `${project.acceptedRoot.rootSha256}.json`), paths.account.uid, 32 * 1024 * 1024); }
    catch (error) {
      // Candidate snapshots publish with the paired transaction; strict enrollment validates that root before publication.
      if (missing(error)) continue;
      throw error;
    }
    if (digest(bytes) !== `sha256:${project.acceptedRoot.rootSha256}`) return true;
    const root = parseProtectedJson(bytes);
    if (!Array.isArray(root.signed?.identities) || !Array.isArray(root.signed?.root?.keyIds)) return true;
    if (root.signed.identities.some(identity => identity.kind === 'public-key' && root.signed.root.keyIds.includes(identity.id)
      && emergency.has(fingerprint(identity.publicKey)))) return true;
  }
  return false;
}
