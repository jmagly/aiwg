import { captureApprovalIdentity } from './authorization-capture-identity.js';
import { requiresHostAcceptance } from '../effects/host-registry/host-acceptance.js';
import { readHostGrantContext as hostGrantContext } from '../effects/host-registry/grant-policy.js';
import { assertAuthorizationExpiry } from './authorization-expiry.js';
// Upgrades a native-confirmation proposal using the host signing key and pinned delegation.
import { effectSession, openLedger } from '../effects/host.js';
import { grantDelegationFailure, readAuthorizationTrust } from '../effects/authorization-trust.js';
import { publicKeyFingerprint } from '../security/artifact-trust.js';
import type { AuthorizationGrant, AuthorizationGrantV2 } from '../effects/authorization-grant.js';
import type { GrantProposal } from './authorization-capture.js';
import type { HitlLayer } from './hitl-types.js';

export async function prepareAdministrativeGrant(projectDir: string, base: AuthorizationGrant,
  proposal: GrantProposal, layers: HitlLayer[]): Promise<AuthorizationGrantV2> {
  if (!proposal.actionDigest || !proposal.delegationRef || base.scope.categories.length !== 1
    || !base.scope.categories[0].startsWith('admin.') || base.scope.verbs.length !== 1 || base.scope.environments.length !== 1
    || base.scope.targets.filter(t => t.startsWith('repo:')).length !== 1
    || base.scope.resources.some(p => /[*?]/.test(p))) throw new Error('Administrative grants require one exact action scope, actionDigest and delegationRef');
  if (base.scope.targets.filter(t => !t.startsWith('repo:') && !t.startsWith('workspace:')).length > 1) {
    throw new Error('Administrative grants require one exact target');
  }
  const ceilings = layers.map(l => l.policy?.tiers?.administrative);
  if (!ceilings.length || ceilings.some(c => !c || !c.categories.includes(base.scope.categories[0]))) throw new Error('Administrative policy ceiling required');
  assertAuthorizationExpiry(base.expiresAt, base.createdAt, Math.min(...ceilings.map(c => c!.maxLifetimeSeconds ?? 14400)));
  if (ceilings.some(c => (base.constraints.maxUses ?? 1) > (c!.maxUses ?? 1))) throw new Error('Administrative use ceiling exceeded');
  const ledger = openLedger(await effectSession(projectDir, 'custom'));
  const selected = await captureApprovalIdentity(ledger, 'administrative', proposal.delegationRef, proposal.principal);
  const keyId = selected.keyId;
  const root = requiresHostAcceptance(ledger) ? hostGrantContext(projectDir, base.createdAt).root : await readAuthorizationTrust(projectDir, base.createdAt);
  const principal = root.signed.identities.find(p => p.kind === 'public-key' && (!selected.principal || p.id === selected.principal) && `sha256:${publicKeyFingerprint(p.publicKey)}` === keyId);
  if (!principal) throw new Error('Administrative signer principal unavailable');
  const grant: AuthorizationGrantV2 = { ...base, apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'administrative',
    constraints: { ...base.constraints, maxUses: base.constraints.maxUses ?? 1 },
    actionDigest: proposal.actionDigest, keyId, delegationRef: proposal.delegationRef,
    signer: { keyId, principal: principal.id, delegationRef: proposal.delegationRef } };
  const failure = grantDelegationFailure(root, grant, keyId, base.createdAt, base.createdAt);
  if (failure) throw new Error(failure);
  return grant;
}
