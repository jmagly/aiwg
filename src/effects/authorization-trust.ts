// Binds v2 grants to the existing artifact trust root and pinned lifecycle state.
import { access, readFile } from 'node:fs/promises';
import { projectAiwgPath } from '../config/project-artifacts.js';
import { parseTrustRoot, parseTrustState, publicKeyFingerprint, sha256, scopeMatches,
  type ArtifactTrustRoot } from '../security/artifact-trust.js';
import { authorizationScopeContains, type AuthorizationDelegationScope } from '../security/authorization-scope.js';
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
      && scope.repos.some(namespace => scope.tiers.some(channel => scopeMatches(revocation.scope, {
        assetType: 'authorization-grant', namespace, channel,
      }))) && effectKeyRevokedAt(revocation, signedAt, now);
  });
}

export function grantKeyRevocationFailure(root: ArtifactTrustRoot, grant: AuthorizationGrant,
  actualKeyId: string, signedAt: string, now: string): string | null {
  const tiers: AuthorizationDelegationScope['tiers'] = [grant.apiVersion === 'authorization-grant.aiwg.io/v2' ? grant.tier : 'standard'];
  const repos = grant.scope.targets.filter(target => target.startsWith('repo:')).map(target => target.slice(5));
  return approvalKeyRevocations(root, { tiers, repos }, actualKeyId, signedAt, now).length
    ? 'key-revoked' : null;
}

type ApprovalDelegationRequest = Pick<AuthorizationGrantV2, 'keyId' | 'signer' | 'delegationRef' | 'tier' | 'createdAt'>
  & { scope: AuthorizationDelegationScope };

/** One decision for real grant signing and read-only diagnostics of proposed approvals. */
export function approvalDelegationFailure(root: ArtifactTrustRoot, grant: ApprovalDelegationRequest,
  actualKeyId: string, signedAt: string, now: string): string | null {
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
  const repos = grant.scope.targets.filter(target => target.startsWith('repo:')).map(target => target.slice(5));
  return approvalDelegationFailure(root, { ...grant, scope: {
    tiers: [grant.tier], categories: grant.scope.categories, repos,
    environments: grant.scope.environments, resources: grant.scope.resources,
  } }, actualKeyId, signedAt, now);
}

/** Called at the final ledger signing boundary, including generic effect writers. */
export async function assertGrantSigningAuthority(ledger: EffectLedger, grant: AuthorizationGrant | undefined,
  keyId: string, signedAt: string): Promise<void> {
  if (!grant) return;
  const reference = grant.apiVersion === 'authorization-grant.aiwg.io/v2' ? grant.delegationRef : 'legacy-standard';
  let root: ArtifactTrustRoot | undefined;
  try { root = grant.apiVersion === 'authorization-grant.aiwg.io/v2'
    ? await readAuthorizationTrust(ledger.projectDir, signedAt) : await readOptionalAuthorizationTrust(ledger.projectDir, signedAt); }
  catch { throw usageError(`delegation '${reference}': authorization trust unavailable`, 'grant-delegation-invalid'); }
  if (!root) return;
  const failure = grantDelegationFailure(root, grant, keyId, signedAt, signedAt);
  if (failure) throw usageError(failure, 'grant-delegation-invalid');
}
