// Read-only approval authority diagnostics against the existing pinned trust root.
import { access } from 'node:fs/promises';
import { projectAiwgPath } from '../config/project-artifacts.js';
import { publicKeyFingerprint } from '../security/artifact-trust.js';
import { authorizationScopeContains, type AuthorizationDelegationScope } from '../security/authorization-scope.js';
import { approvalDelegationFailure, approvalKeyRevocations, readAuthorizationTrust, readPinnedAuthorizationTrust } from './authorization-trust.js';
import type { Session } from './host.js';

interface ApprovalDelegationStatus extends AuthorizationDelegationScope {
  delegationRef: string;
  until: string;
}

export interface KeyTrustStatus {
  status: 'trusted' | 'not trusted' | 'revoked' | 'unknown';
  reason?: string;
  tiers: string[];
  until?: string;
  delegations?: ApprovalDelegationStatus[];
  revokedAt?: string;
}

export async function approvalKeyTrust(session: Session, fingerprint: string | undefined, now: string, repo?: string): Promise<KeyTrustStatus> {
  const unknown = (reason: string): KeyTrustStatus => ({ status: 'unknown', reason, tiers: [] });
  let root;
  try {
    root = await readPinnedAuthorizationTrust(session.projectDir, now);
  } catch {
    for (const [file, reason] of [
      ['artifact-trust-root.json', 'no trust file set up yet'],
      ['artifact-trust-state.json', 'no pinned trust state set up yet'],
    ]) {
      try { await access(projectAiwgPath(session.projectDir, 'security', file)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return unknown(reason); }
    }
    return unknown('the trust file is unreadable, invalid, or does not match its recorded state');
  }
  if (Date.parse(now) > Date.parse(root.signed.expiresAt)) return unknown('the trust file has expired');
  if (Date.parse(now) < Date.parse(root.signed.issuedAt)) return unknown('the trust file is not valid yet');
  try { await readAuthorizationTrust(session.projectDir, now); }
  catch { return unknown('the trust file does not match its recorded state'); }
  if (!fingerprint) return unknown('the approval key is not readable');
  const identities = root.signed.identities.filter(identity => identity.kind === 'public-key'
    && identity.algorithm === 'ed25519' && `sha256:${publicKeyFingerprint(identity.publicKey)}` === fingerprint);
  const ids = identities.map(identity => identity.id);
  const delegations: ApprovalDelegationStatus[] = [];
  for (const delegation of root.signed.delegations) {
    const authority = delegation.authorizationScope;
    if (!authority) continue;
    const groups = new Map<string, ApprovalDelegationStatus>();
    for (const tier of authority.tiers) {
      const repos = (repo ? [repo] : authority.repos).filter(repository => {
        const scope = { ...authority, tiers: [tier], repos: [repository] };
        if (!authorizationScopeContains(authority, scope)) return false;
        return identities.some(identity => !approvalDelegationFailure(root, {
          keyId: fingerprint, signer: { principal: identity.id, keyId: fingerprint },
          delegationRef: delegation.id, tier, createdAt: now, scope,
        }, fingerprint, now, now));
      });
      if (!repos.length) continue;
      const groupKey = JSON.stringify(repos);
      const group = groups.get(groupKey);
      if (group) { group.tiers.push(tier); continue; }
      const expiries = [root.signed.expiresAt];
      let current = delegation;
      while (true) {
        if (current.expiresAt) expiries.push(current.expiresAt);
        if (current.parent === 'root') break;
        current = root.signed.delegations.find(entry => entry.id === current.parent)!;
      }
      groups.set(groupKey, { ...authority, delegationRef: delegation.id, tiers: [tier], repos,
        until: expiries.sort((a, b) => Date.parse(a) - Date.parse(b))[0] });
    }
    delegations.push(...groups.values());
  }
  if (delegations.length) return {
    status: 'trusted', delegations,
    tiers: [...new Set(delegations.flatMap(delegation => delegation.tiers))].sort(),
    until: delegations.map(delegation => delegation.until).sort((a, b) => Date.parse(a) - Date.parse(b))[0],
  };
  // Preserve revocation diagnostics even if the key no longer has a delegation.
  const revoked = approvalKeyRevocations(root, {
    tiers: ['standard', 'administrative', 'break-glass'],
    repos: repo ? [repo] : root.signed.revocations.flatMap(revocation => revocation.scope.namespaces),
  }, fingerprint, now, now);
  if (revoked.length) return { status: 'revoked', tiers: [],
    revokedAt: revoked.map(revocation => revocation.effectiveAt).sort((a, b) => Date.parse(a) - Date.parse(b))[0] };
  return { status: 'not trusted', reason: ids.length ? `the trust file has no current approval delegation for this key${repo ? ` and repository ${repo}` : ''}`
    : "the trust file doesn't list this key", tiers: [] };
}

export function trustText(trust: KeyTrustStatus): string {
  if (trust.status === 'trusted') return trust.delegations!.map(delegation => {
    const repos = delegation.repos.includes('*') ? 'any repository' : delegation.repos.slice(0, 3).join(', ')
      + (delegation.repos.length > 3 ? ` and ${delegation.repos.length - 3} more` : '');
    return `trusted to approve ${delegation.tiers.join(', ')} for ${repos} until ${delegation.until}`
      + `\n    Delegation: ${delegation.delegationRef}; categories: ${delegation.categories.join(', ')}; environments: ${delegation.environments.join(', ')}`;
  }).join('\n               ');
  if (trust.status === 'revoked') return `revoked on ${trust.revokedAt}`;
  return `${trust.status}: ${trust.reason}`;
}
