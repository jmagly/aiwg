// Archive eligibility checks current root authority independently of state and stricter adoption policy.
import { validatePublicKeyMaterial } from '../../security/trust-public-key.js';
import { bootstrapTrustRoot, sha256 } from '../../security/artifact-trust.js';
import { normalizeCustodianLabel } from '../../security/authorization-scope.js';
export function validLegacyRoot(bytes: Uint8Array, now = new Date().toISOString()): boolean {
  try {
    const { root, authorizedIdentities } = bootstrapTrustRoot(bytes, sha256(bytes), now);
    for (const identity of root.signed.identities) if (identity.kind === 'public-key') validatePublicKeyMaterial(identity);
    const groups = new Set(authorizedIdentities.map(id => normalizeCustodianLabel(root.signed.identities.find(i => i.id === id)!.independenceGroup)));
    return Date.parse(now) < Date.parse(root.signed.expiresAt) && groups.size >= root.signed.root.threshold;
  } catch { return false; }
}
