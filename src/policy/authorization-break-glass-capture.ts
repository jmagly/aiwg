// Adds emergency bounds to the existing native-confirmation capture and trust-root signing boundary.
import { effectSession, openLedger } from '../effects/host.js';
import { grantDelegationFailure, readAuthorizationTrust } from '../effects/authorization-trust.js';
import { publicKeyFingerprint } from '../security/artifact-trust.js';
import type { AuthorizationGrant, AuthorizationGrantV2 } from '../effects/authorization-grant.js';
import type { GrantProposal } from './authorization-capture.js';
import type { HitlLayer } from './hitl-types.js';
import { hitlPolicyVersion } from './hitl.js';
import { loadHitlLayers } from './hitl-config.js';

export async function prepareBreakGlassGrant(project: string, base: AuthorizationGrant,
  proposal: GrantProposal, layers: HitlLayer[]): Promise<AuthorizationGrantV2> {
  if (!proposal.reason?.trim()) throw new Error('break-glass-reason-required');
  if (!proposal.actionDigest || !proposal.delegationRef || base.scope.categories.some(c => !c.startsWith('admin.'))
    || !base.scope.targets.some(t => t.startsWith('repo:'))) throw new Error('break-glass-admin-scope-and-digest-required');
  const ceilings = layers.map(l => l.policy?.tiers?.['break-glass']);
  if (!ceilings.length || ceilings.some(c => !c || base.scope.categories.some(category => !c.categories.includes(category)))) {
    throw new Error('break-glass-policy-ceiling-missing');
  }
  if (ceilings.some(c => !c!.notifications?.length)) throw new Error('break-glass-notifications-missing');
  const lifetime = Date.parse(base.expiresAt) - Date.parse(base.createdAt);
  if (!Number.isFinite(lifetime) || lifetime <= 0 || ceilings.some(c => lifetime > (c!.maxLifetimeSeconds ?? 14400) * 1000)
    || ceilings.some(c => (base.constraints.maxUses ?? 1) > (c!.maxUses ?? 1))) throw new Error('break-glass-lifetime-or-use-ceiling-exceeded');
  const evaluatedAt = Date.now();
  if (layers.some(l => !l.policy?.enabled || Date.parse(l.policy.expiresAt) <= evaluatedAt
    || Date.parse(l.policy.reviewedAt) > evaluatedAt
    || evaluatedAt - Date.parse(l.policy.reviewedAt) >= l.policy.maxAgeSeconds * 1000)) {
    throw new Error('break-glass-policy-expired-or-revoked');
  }
  const ledger = openLedger(await effectSession(project, 'custom'));
  const keyId = (await ledger.signingKey()).keyid;
  const root = await readAuthorizationTrust(project, base.createdAt);
  const principal = root.signed.identities.find(p => p.kind === 'public-key' && `sha256:${publicKeyFingerprint(p.publicKey)}` === keyId);
  if (!principal) throw new Error('break-glass-signer-unavailable');
  const grant: AuthorizationGrantV2 = { ...base, apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'break-glass',
    constraints: { ...base.constraints, maxUses: base.constraints.maxUses ?? 1 },
    actionDigest: proposal.actionDigest, reason: proposal.reason.trim(), reviewRequiredBy: base.expiresAt,
    keyId, delegationRef: proposal.delegationRef, signer: { keyId, principal: principal.id, delegationRef: proposal.delegationRef } };
  const failure = grantDelegationFailure(root, grant, keyId, base.createdAt, base.createdAt);
  if (failure) throw new Error(failure);
  return grant;
}

/** Recheck the frozen proposal after the native answer; policy/key changes require a fresh question. */
export async function recheckBreakGlassGrant(project: string, grant: AuthorizationGrantV2) {
  if (Date.now() >= Date.parse(grant.expiresAt)) throw new Error('break-glass-grant-expired');
  const { layers } = await loadHitlLayers(project);
  if (hitlPolicyVersion(layers) !== grant.policyVersion) throw new Error('break-glass-policy-changed');
  const prepared = await prepareBreakGlassGrant(project, grant, { ...grant.scope, tier: 'break-glass',
    actionDigest: grant.actionDigest, delegationRef: grant.delegationRef, reason: grant.reason,
    expiresAt: grant.expiresAt, maxImpact: grant.constraints.maxImpact, maxUses: grant.constraints.maxUses }, layers);
  if (prepared.keyId !== grant.keyId) throw new Error('break-glass-signer-changed');
}
