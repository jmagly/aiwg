import { assertCaptureSigningAllowed } from '../policy/authorization-prepare-context.js';
import { approvalProofFailure, approvalSignedAt } from './authorization-approval.js';
import { requiresHostAcceptance } from './host-registry/host-acceptance.js';
// Binds v2 grants to the existing artifact trust root and pinned lifecycle state.
import { access, readFile } from 'node:fs/promises';
import { projectAiwgPath } from '../config/project-artifacts.js';
import { parseTrustRoot, parseTrustState, publicKeyFingerprint, sha256, scopeMatches, validateTrustRoot,
  type ArtifactTrustRoot } from '../security/artifact-trust.js';
import { authorizationScopeContains, type AuthorizationDelegationScope } from '../security/authorization-scope.js';
import { CustodianLabelError } from '../security/custodian-label.js';
import { roleGrantFailure } from '../security/exact-role-authority.js';
import { effectKeyRevokedAt } from './keyring.js';
import { integrityError, usageError } from './errors.js';
import type { AuthorizationGrant, AuthorizationGrantV2 } from './authorization-grant.js';
import type { EffectLedger } from './ledger.js';

/** Load the existing digest/version pin; bundle verification classifies root time windows itself. */
export async function readPinnedAuthorizationTrust(projectDir: string, now: string): Promise<ArtifactTrustRoot> {
  const root = await readFile(projectAiwgPath(projectDir, 'security', 'artifact-trust-root.json'));
  const state = parseTrustState(await readFile(projectAiwgPath(projectDir, 'security', 'artifact-trust-state.json')));
  const parsed = parseTrustRoot(root);
  if (sha256(root) !== state.rootSha256 || parsed.signed.version !== state.rootVersion
    || Date.parse(now) < Date.parse(state.trustedTime)) throw integrityError('authorization-trust-state');
  return parsed;
}

export async function readAuthorizationTrust(projectDir: string, now: string): Promise<ArtifactTrustRoot> {
  const parsed = await readPinnedAuthorizationTrust(projectDir, now);
  if (Date.parse(now) > Date.parse(parsed.signed.expiresAt) || Date.parse(now) < Date.parse(parsed.signed.issuedAt)) {
    throw integrityError('authorization-trust-state');
  }
  return parsed;
}

/** Legacy records need no root; once configured, its revocations also cover legacy signing keys. */
export async function readOptionalAuthorizationTrust(projectDir: string, now: string): Promise<ArtifactTrustRoot | undefined> {
  let present = false;
  for (const file of ['artifact-trust-root.json', 'artifact-trust-state.json']) {
    try { await access(projectAiwgPath(projectDir, 'security', file)); present = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return present ? readAuthorizationTrust(projectDir, now) : undefined;
}

/** Shared revocation selection for a proposed approval, using repository namespaces. */
export function approvalKeyRevocations(root: ArtifactTrustRoot, scope: Pick<AuthorizationDelegationScope, 'tiers' | 'repos'>,
  actualKeyId: string, signedAt: string, now: string) {
  return root.signed.revocations.filter(revocation => {
    const identity = root.signed.identities.find(entry => entry.id === revocation.identityId);
    const keyId = revocation.keyId ?? (identity?.kind === 'public-key' ? `sha256:${publicKeyFingerprint(identity.publicKey)}` : undefined);
    return keyId === actualKeyId
      // With no repository, only a revocation covering every namespace applies.
      && (scope.repos.length
        ? scope.repos.some(namespace => scope.tiers.some(channel => scopeMatches(revocation.scope, {
          assetType: 'authorization-grant', namespace, channel,
        })))
        : revocation.scope.namespaces.includes('*') && scope.tiers.some(channel => scopeMatches(revocation.scope, {
          assetType: 'authorization-grant', namespace: '', channel,
        })))
      && effectKeyRevokedAt(revocation, signedAt, now);
  });
}

export function grantKeyRevocationFailure(root: ArtifactTrustRoot, grant: AuthorizationGrant,
  actualKeyId: string, signedAt: string, now: string): string | null {
  validateTrustRoot(root);
  const tiers: AuthorizationDelegationScope['tiers'] = [grant.apiVersion !== 'authorization-grant.aiwg.io/v1' ? grant.tier : 'standard'];
  const repos = grant.scope.targets.filter(target => target.startsWith('repo:')).map(target => target.slice(5));
  return approvalKeyRevocations(root, { tiers, repos }, actualKeyId, signedAt, now).length
    ? 'key-revoked' : null;
}

type ApprovalDelegationRequest = Pick<AuthorizationGrantV2, 'keyId' | 'signer' | 'delegationRef' | 'tier' | 'createdAt'>
  & { scope: AuthorizationDelegationScope; /** The real grant being signed; role grants need its exact shape. */ grant?: AuthorizationGrant };

/** One decision for real grant signing and read-only diagnostics of proposed approvals. */
export function approvalDelegationFailure(root: ArtifactTrustRoot, grant: ApprovalDelegationRequest,
  actualKeyId: string, signedAt: string, now: string): string | null {
  validateTrustRoot(root);
  const fail = (reason: string) => `delegation '${grant.delegationRef}': ${reason}`;
  const principal = root.signed.identities.find(identity => identity.id === grant.signer.principal);
  if (!principal || principal.kind !== 'public-key' || principal.algorithm !== 'ed25519'
    || `sha256:${publicKeyFingerprint(principal.publicKey)}` !== actualKeyId
    || grant.keyId !== actualKeyId || grant.signer.keyId !== actualKeyId
    || (grant.signer.delegationRef !== undefined && grant.signer.delegationRef !== grant.delegationRef)) {
    return fail('signer-key-mismatch');
  }
  const delegation = root.signed.delegations.find(entry => entry.id === grant.delegationRef);
  if (!delegation || !delegation.keyIds.includes(principal.id)) return fail('principal-not-delegated');
  const roleFailure = grant.grant ? roleGrantFailure(delegation.authorizationScope, grant.grant) : null;
  if (roleFailure) return fail(roleFailure);
  // One ledger signature cannot satisfy a role requiring multiple independent principals.
  if (delegation.threshold !== 1) return fail('threshold-unavailable');
  if (grant.tier === 'break-glass') {
    const aliases = root.signed.identities.filter(p => p.kind === 'public-key'
      && `sha256:${publicKeyFingerprint(p.publicKey)}` === actualKeyId).map(p => p.id);
    const ordinary = [root.signed.root, ...root.signed.delegations].some(d => d.keyIds.some(id => aliases.includes(id))
      && d.authorizationScope?.tiers.some(t => t === 'standard' || t === 'administrative'));
    if (ordinary) return fail('break-glass-signer-class-required');
  }
  const at = Date.parse(signedAt);
  if (!Number.isFinite(at) || Date.parse(grant.createdAt) > at) return fail('signing-time-invalid');
  let current = delegation;
  while (true) {
    if ((current.notBefore && at < Date.parse(current.notBefore))
      || (current.expiresAt && at >= Date.parse(current.expiresAt))) return fail('expired-or-not-yet-valid');
    if (current.parent === 'root') break;
    current = root.signed.delegations.find(entry => entry.id === current.parent)!;
  }
  if (!grant.scope.repos.length || !delegation.authorizationScope
    || !authorizationScopeContains(delegation.authorizationScope, grant.scope)) return fail(`scope-does-not-cover-${grant.tier}`);
  // Emergency authority ends at effective key revocation, even for an older valid signature.
  const revoked = approvalKeyRevocations(root, grant.scope, actualKeyId, signedAt, now).length
    || (grant.tier === 'break-glass' && approvalKeyRevocations(root, grant.scope, actualKeyId, now, now).length);
  return revoked ? fail('key-revoked') : null;
}

export function grantDelegationFailure(root: ArtifactTrustRoot, grant: AuthorizationGrant,
  actualKeyId: string, signedAt: string, now: string): string | null {
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v1') return grantKeyRevocationFailure(root, grant, actualKeyId, signedAt, now);
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v3') {
    if (actualKeyId === grant.keyId) return 'independent-approval-required';
    const routineRevoked = grantKeyRevocationFailure(root, grant, actualKeyId, signedAt, now);
    if (routineRevoked) return routineRevoked;
    const failure = approvalProofFailure(root, grant, actualKeyId, signedAt);
    if (failure) return failure;
    const atApproval = approvalSignedAt(grant);
    const atRecord = approvalDelegationFailure(root, { ...grant, grant, scope: {
      tiers: [grant.tier], categories: grant.scope.categories,
      repos: grant.scope.targets.filter(t => t.startsWith('repo:')).map(t => t.slice(5)),
      environments: grant.scope.environments, resources: grant.scope.resources,
    } }, grant.keyId, signedAt, now);
    if (atRecord) return atRecord;
    actualKeyId = grant.keyId;
    signedAt = atApproval;
  }
  const repos = grant.scope.targets.filter(target => target.startsWith('repo:')).map(target => target.slice(5));
  return approvalDelegationFailure(root, { ...grant, grant, scope: {
    tiers: [grant.tier], categories: grant.scope.categories, repos,
    environments: grant.scope.environments, resources: grant.scope.resources,
  } }, actualKeyId, signedAt, now);
}

/** Called at the final ledger signing boundary, including generic effect writers. */
export async function assertGrantSigningAuthority(ledger: EffectLedger, grant: AuthorizationGrant | undefined,
  keyId: string, signedAt: string): Promise<void> {
  assertCaptureSigningAllowed();
  if (!grant) return;
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v3') {
    if (!requiresHostAcceptance(ledger)) throw usageError('host-strict-approval-not-active', 'grant-delegation-invalid');
    const { loadHitlLayers } = await import('../policy/hitl-config.js');
    const { hitlPolicyVersion } = await import('../policy/hitl.js');
    if (hitlPolicyVersion((await loadHitlLayers(ledger.projectDir)).layers) !== grant.policyVersion
      || !grant.provenance.nativeEventRef || grant.grantedBy.authenticationRef !== `mcp-elicitation:${grant.provenance.sessionId}:${grant.provenance.nativeEventRef}`
      || grant.expiresAt !== 'until-revoked' && Date.parse(ledger.now()) >= Date.parse(grant.expiresAt)) throw usageError('strict-capture-input-changed', 'grant-delegation-invalid');
  }
  const { assertRenewalGrant } = await import('../policy/renewal-grant.js');
  await assertRenewalGrant(ledger.projectDir, grant, signedAt);
  const { assertMaintenanceGrant } = await import('./host-registry/trust-maintenance.js');
  assertMaintenanceGrant(ledger.projectDir, grant, signedAt);
  if (requiresHostAcceptance(ledger)) {
    const { readHostGrantContext, hostGrantFailure } = await import('./host-registry/grant-policy.js');
    const context = readHostGrantContext(ledger.projectDir, ledger.now());
    const failure = hostGrantFailure(context.project, grant, keyId, signedAt) ?? grantDelegationFailure(context.root, grant, keyId, signedAt, ledger.now());
    if (failure) throw usageError(failure, 'grant-delegation-invalid');
    return;
  }
  const reference = grant.apiVersion !== 'authorization-grant.aiwg.io/v1' ? grant.delegationRef : 'legacy-standard';
  let root: ArtifactTrustRoot | undefined;
  try { root = grant.apiVersion !== 'authorization-grant.aiwg.io/v1'
    ? await readAuthorizationTrust(ledger.projectDir, signedAt) : await readOptionalAuthorizationTrust(ledger.projectDir, signedAt); }
  catch (error) {
    if (error instanceof CustodianLabelError) throw error;
    throw usageError(`delegation '${reference}': authorization trust unavailable`, 'grant-delegation-invalid');
  }
  if (!root) return;
  const failure = grantDelegationFailure(root, grant, keyId, signedAt, signedAt);
  if (failure) throw usageError(failure, 'grant-delegation-invalid');
}
