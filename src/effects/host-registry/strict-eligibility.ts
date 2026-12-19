// Classify historical approvals through the same current policy resolver as live use.
import { readFrozenPlan, type FrozenPlan } from './frozen-plan.js';
import { hostAction, categoryResources } from './administrative.js';
import { resolveFrozenRenewal } from '../../policy/renewal-authority.js';
import { resolveHitlAuthorization } from '../../policy/hitl.js';
import type { HitlContext, HitlAction } from '../../policy/hitl-types.js';
import type { StoredAuthorizationGrant } from '../authorization-store.js';
export function historicalStandardEligible(entry: StoredAuthorizationGrant, context: HitlContext): boolean {
  const grant = entry.grant;
  if (grant.scope.resources.some(resource => resource.startsWith('role:'))) throw new Error('STRICT_APPROVAL_ELIGIBILITY_UNAVAILABLE: canonical role evidence is required');
  const wildcard = grant.scope.resources.some(resource => /[*?]/.test(resource));
  // A concrete authorized witness proves eligibility; failure to find one never proves a glob empty.
  const resources = grant.scope.resources.flatMap(resource => /[*?]/.test(resource)
    ? [resource.replace(/\*\*|\*|\?/g, 'a'), resource.replace(/\*\*|\*/g, '').replace(/\?/g, 'a')] : [resource]);
  const snapshot = context.durableAuthorization!;
  const selected = { ...context, durableAuthorization: { ...snapshot, candidateEffectId: entry.effectId } };
  const targets = grant.scope.targets.filter(target => !target.startsWith('workspace:'));
  let probes = 0;
  for (const repo of targets.filter(target => target.startsWith('repo:'))) for (const target of targets)
    for (const category of grant.scope.categories) for (const environment of grant.scope.environments)
      for (const verb of grant.scope.verbs) for (const resource of resources) {
        if (++probes > 100000) throw new Error('STRICT_APPROVAL_ELIGIBILITY_UNAVAILABLE: scope exceeds bounded classification');
        const resolution = resolveHitlAuthorization({ category, environment, verb, repo: repo.slice(5), target,
          resources: [resource], reversible: true, impact: 'low' }, selected);
        if (resolution.decision === 'auto-authorized' && resolution.authorizationGrant?.effectId === entry.effectId) return true;
      }
  if (wildcard) throw new Error('STRICT_APPROVAL_ELIGIBILITY_UNAVAILABLE: no exact authorized witness for wildcard scope');
  return false;
}
export function historicalAdminEligible(entry: StoredAuthorizationGrant, context: HitlContext): boolean {
  const grant = entry.grant;
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v1' || grant.tier === 'standard') return false;
  const repos = grant.scope.targets.filter(t => t.startsWith('repo:'));
  const otherTargets = grant.scope.targets.filter(t => !t.startsWith('repo:') && !t.startsWith('workspace:'));
  // Do not guess an action from opaque/wildcard history: an exact inventory must refuse ambiguity.
  if (repos.length !== 1 || otherTargets.length > 1 || grant.scope.resources.some(r => /[*?]/.test(r))) {
    throw new Error('STRICT_APPROVAL_ELIGIBILITY_UNAVAILABLE: recapture or revoke ambiguous administrative scope');
  }
  let frozen: FrozenPlan | undefined;
  if (grant.actionDigest) {
    try { frozen = readFrozenPlan(grant.actionDigest); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('STRICT_APPROVAL_ELIGIBILITY_UNAVAILABLE'); }
  }
  for (const category of grant.scope.categories) for (const environment of grant.scope.environments) for (const verb of grant.scope.verbs) {
    let action: HitlAction = { category, environment, verb, repo: repos[0].slice(5), target: otherTargets[0] ?? repos[0],
      resources: grant.scope.resources, reversible: true, impact: 'low' as const, inputDigest: grant.actionDigest };
    if (frozen) {
      const affected = frozen.plan.affectedProjects.find(a => a.categories.includes(category)
        && frozen!.before.projects.some(p => p.id === a.projectId && p.project === repos[0].slice(5)
          && context.durableAuthorization?.workspaces.includes(p.workspace.path)));
      const project = frozen.before.projects.find(p => p.id === affected?.projectId);
      if (!project || !affected) throw new Error('STRICT_APPROVAL_ELIGIBILITY_UNAVAILABLE');
      action = { ...hostAction(project, category, grant.actionDigest!, categoryResources(category, affected.resources)),
        ...(frozen.plan.renewal ? { policyRenewal: frozen.plan.renewal } : {}) };
    }
    const selected = { ...context, grantId: grant.grantId };
    const resolution = frozen?.plan.renewal ? resolveFrozenRenewal(action, selected, frozen) : resolveHitlAuthorization(action, selected);
    if (resolution.decision === 'auto-authorized' && resolution.authorizationGrants?.some(g => g.effectId === entry.effectId)) return true;
  }
  return false;
}
