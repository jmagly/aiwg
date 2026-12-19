import { capturePreparationContext } from './authorization-prepare-context.js';
// Resolve approval identities from the accepted host tuple without loading an approval provider.
import { readHostGrantContext } from '../effects/host-registry/grant-policy.js';
import { requiresHostAcceptance } from '../effects/host-registry/host-acceptance.js';
import { publicKeyFingerprint } from '../security/artifact-trust.js';
import type { EffectLedger } from '../effects/ledger.js';
import type { AuthorizationTier } from '../effects/authorization-grant.js';
import { readPublicHostContext } from '../security/trust-host-read.mjs';
import { maintenanceContext } from '../effects/host-registry/trust-maintenance.js';
export function strictCaptureContext(ledger: EffectLedger) {
  const prospective = capturePreparationContext(ledger.projectDir); if (prospective) return prospective;
  if (!requiresHostAcceptance(ledger)) return null;
  // Legacy preview/decline still works before adoption; persistence requires accepted host authority.
  const context = maintenanceContext(ledger.projectDir, ledger.now()) ?? readPublicHostContext(ledger.projectDir, false);
  if (!context || context.project.approvalPolicy !== 'strict-independent') return null;
  return readHostGrantContext(ledger.projectDir, ledger.now());
}
export async function captureApprovalIdentity(ledger: EffectLedger, tier: AuthorizationTier, delegationRef?: string, principal?: string) {
  const context = strictCaptureContext(ledger);
  if (!context) return { keyId: (await ledger.signerIdentity()).keyid, principal: undefined };
  const tuples = context.project.approvals.filter(tuple => tuple.tier === tier && tuple.mode === 'independent'
    && (!principal || tuple.principal === principal) && (!delegationRef || tuple.delegationIds.includes(delegationRef)));
  if (tuples.length !== 1) throw new Error('HOST_APPROVAL_TUPLE_REQUIRED: select one principal, tier and delegation');
  const tuple = tuples[0];
  const provider = context.registry.providers.find(p => p.id === tuple.providerRef);
  const keyId = `sha256:${publicKeyFingerprint(tuple.publicSpkiDer)}`;
  const identity = context.root.signed.identities.find(p => p.id === tuple.principal);
  if (!provider || !['file', 'hardware'].includes(provider.kind) || provider.publicSpkiDer !== tuple.publicSpkiDer
    || !identity || identity.kind !== 'public-key' || identity.publicKey !== tuple.publicSpkiDer
    || Object.values(context.project.routine).some(binding => context.registry.providers.find(p => p.id === binding?.providerRef)?.publicSpkiDer === tuple.publicSpkiDer)) {
    throw new Error('HOST_INDEPENDENT_APPROVAL_REQUIRED');
  }
  return { keyId, principal: tuple.principal };
}
