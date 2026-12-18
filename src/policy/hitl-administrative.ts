import { administrativeUseDigest } from './rebind-use.js';
import { protectedRenewal } from './renewal-authority.js';
import { normalizeCustodianLabel } from '../security/custodian-label.js';
// Administrative authority uses verified grants and the existing receipt/use ledger.
import type { HitlAction, HitlContext, HitlResolution } from './hitl-types.js';
import { matchDurableAuthorization } from './hitl-durable.js';

export function resolveAdministrativeAuthorization(action: HitlAction, context: HitlContext, policyVersion: string,
  glob: (pattern: string, path: string) => boolean, tier: 'administrative' | 'break-glass' = 'administrative'): HitlResolution {
  const refuse = (reason: string): HitlResolution => ({ decision: 'escalate', reason: tier === 'break-glass' ? reason.replaceAll('administrative', tier) : reason, policyVersion,
    tier, matchedProfile: null, provenance: 'durable-user' });
  if (!action.inputDigest) return refuse('administrative-action-digest-missing');
  if (context.expectedPolicyVersion && context.expectedPolicyVersion !== policyVersion) return refuse('stale-policy-version');
  let renewal: { createdAt: string } | null;
  try { renewal = protectedRenewal(action, context.layers, context.now); } catch { return refuse('invalid-protected-renewal'); }
  const now = Date.parse(context.now);
  const ceilings = context.layers.map(layer => layer.policy?.tiers?.[tier]);
  if (!ceilings.length || ceilings.some(c => !c)) return refuse('administrative-policy-ceiling-missing');
  for (const { policy: p } of context.layers) {
    if (tier === 'break-glass' && !p?.tiers?.['break-glass']?.notifications?.length) return refuse('break-glass-notifications-missing');
    if (!p?.enabled) return refuse('policy-revoked');
    if (!renewal && now >= Date.parse(p.expiresAt)) return refuse('policy-expired');
    if (!renewal && (Date.parse(p.reviewedAt) > now || now - Date.parse(p.reviewedAt) >= p.maxAgeSeconds * 1000)) return refuse('stale-policy-review');
    if (!p.tiers![tier]!.categories.includes(action.category)) return refuse('administrative-category-outside-policy');
    if (tier === 'administrative' && p.requireReview.some(s => (!s.categories || s.categories.includes(action.category))
      && (!s.repos || s.repos.includes(action.repo)) && (!s.environments || s.environments.includes(action.environment))
      && (!s.resources || action.resources.some(path => s.resources!.some(g => glob(g, path)))))) return refuse('policy-requires-review');
  }
  const snapshot = context.durableAuthorization;
  if (!snapshot) return refuse('administrative-grant-missing');
  let useDigest: string;
  try { useDigest = administrativeUseDigest(action)!; } catch { return refuse('invalid-protected-administrative-action'); }
  const maxUses = Math.min(...ceilings.map(c => c!.maxUses ?? 1));
  if (snapshot.usageUnavailable || snapshot.historyUnavailable || (snapshot.digestUses?.[useDigest] ?? 0) >= maxUses) {
    return refuse('administrative-digest-already-used');
  }
  const lifetime = Math.min(...ceilings.map(c => (c!.maxLifetimeSeconds ?? 14400))) * 1000;
  const threshold = Math.max(...ceilings.map(c => c!.threshold));
  const candidates = snapshot.grants.filter(({ grant: g }) => g.apiVersion !== 'authorization-grant.aiwg.io/v1'
    && g.tier === tier);
  const revoked = new Set(snapshot.grants.flatMap(({ grant }) => [grant.revokes, grant.supersedes].filter(Boolean)));
  const primary = context.grantId ? candidates.filter(e => e.grant.grantId === context.grantId) : candidates;
  if (!primary.length) return refuse(snapshot.rejected?.length ? `administrative-delegation-invalid: ${snapshot.rejected.map(r => r.reason).join('; ')}` : 'administrative-grant-missing');
  const eligible = (entry: typeof candidates[number]): string | null => {
    const g = entry.grant;
    if (revoked.has(g.grantId)) return 'administrative-grant-refused:revocation';
    if ((snapshot.uses[entry.effectId] ?? 0) >= maxUses) return 'administrative-digest-already-used';
    if (g.apiVersion === 'authorization-grant.aiwg.io/v1' || g.actionDigest !== action.inputDigest) return 'administrative-digest-mismatch';
    if (tier === 'break-glass' && (g.tier !== 'break-glass' || !g.reason?.trim() || !g.reviewRequiredBy)) return 'break-glass-reason-or-review-missing';
    if (g.expiresAt === 'until-revoked' || Date.parse(g.expiresAt) - Date.parse(g.createdAt) > lifetime) return 'administrative-lifetime-exceeded';
    if (g.constraints.maxUses !== undefined && (snapshot.digestUses?.[useDigest] ?? 0) >= g.constraints.maxUses) return 'administrative-digest-already-used';
    if (renewal && Date.parse(g.createdAt) < Date.parse(renewal.createdAt)) return 'renewal-grant-predates-attempt';
    if (now >= Date.parse(g.expiresAt)) return 'administrative-grant-expired';
    // A broad standard scope cannot become an administrative capability.
    if (tier === 'administrative' && (g.scope.categories.length !== 1 || g.scope.verbs.length !== 1 || g.scope.environments.length !== 1
      || g.scope.targets.filter(t => t.startsWith('repo:')).length !== 1
      || g.scope.resources.length !== action.resources.length || !action.resources.every(p => g.scope.resources.includes(p)))) return 'administrative-descriptor-mismatch';
    const customTargets = g.scope.targets.filter(t => !t.startsWith('repo:') && !t.startsWith('workspace:'));
    if (tier === 'administrative' && (customTargets.length > 1 || (customTargets[0] ?? `repo:${action.repo}`) !== (action.target ?? `repo:${action.repo}`))) return 'administrative-descriptor-mismatch';
    // Reuse all ordinary bounds, revocation, workspace and scope checks; only the tier is handled here.
    const match = matchDurableAuthorization(action, { ...snapshot, grants: [entry] }, now, glob);
    const fields = match.nearest?.fields.filter(f => f !== 'tier') ?? [];
    return fields.length ? `administrative-grant-refused:${fields.join(',')}` : null;
  };
  const selected = primary.find(e => !eligible(e));
  if (!selected) return refuse(eligible(primary[0])!);
  const approvals = [selected];
  const principals = new Set([selected.grant.apiVersion !== 'authorization-grant.aiwg.io/v1' ? selected.grant.signer.principal : '']);
  const group = (principal: string) => normalizeCustodianLabel(snapshot.principalGroups?.[principal] ?? principal);
  const groups = new Set([...principals].map(group));
  const keys = new Set([selected.grant.apiVersion !== 'authorization-grant.aiwg.io/v1' ? selected.grant.keyId : '']);
  for (const entry of candidates) {
    const g = entry.grant;
    if (approvals.length >= threshold) break;
    if (g.apiVersion === 'authorization-grant.aiwg.io/v1' || eligible(entry) || principals.has(g.signer.principal) || groups.has(group(g.signer.principal)) || keys.has(g.keyId)) continue;
    approvals.push(entry); principals.add(g.signer.principal); keys.add(g.keyId); groups.add(group(g.signer.principal));
  }
  if (approvals.length < threshold) return refuse(`administrative-threshold-not-met:${approvals.length}/${threshold}`);
  const link = (e: typeof selected) => ({ grantId: e.grant.grantId, effectId: e.effectId, recordHash: e.recordHash });
  const expiry = Math.min(...approvals.map(e => Date.parse(e.grant.expiresAt)), ...(renewal ? [now + 120_000] : context.layers.flatMap(({ policy: p }) =>
    [Date.parse(p!.expiresAt), Date.parse(p!.reviewedAt) + p!.maxAgeSeconds * 1000])));
  return { decision: 'auto-authorized', reason: `${tier}-grant-authorization`, tier,
    policyVersion, matchedProfile: null, provenance: 'durable-user', expiresAt: new Date(expiry).toISOString(),
    authorizationGrant: link(selected), authorizationGrants: approvals.map(link) };
}
