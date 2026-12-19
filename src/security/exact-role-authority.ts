// Role identity is a literal digest comparison independent of operational scope containment.
import { exactWorkspaceTargets } from '../policy/authorization-workspaces.js';
import type { AuthorizationGrant } from '../effects/authorization-grant.js';
import type { AuthorizationDelegationScope } from './authorization-scope.js';

export function exactRoleResource(scope: AuthorizationDelegationScope | undefined, resource: string): boolean {
  if (!scope || scope.tiers.length !== 1 || scope.tiers[0] !== 'standard'
    || !['role.change', 'role.assign'].every(category => scope.categories.includes(category))) return false;
  const roles = scope?.resources.filter(value => value.startsWith('role:')) ?? [];
  return /^role:sha256:[a-f0-9]{64}$/.test(resource) && roles.length === 1 && roles[0] === resource
    && !scope.resources.includes('*');
}

export function roleGrantFailure(scope: AuthorizationDelegationScope | undefined, grant: AuthorizationGrant): string | null {
  const delegatedRole = scope?.resources.some(value => value.startsWith('role:'))
    || scope?.categories.some(value => value.startsWith('role.'));
  const requestedRole = grant.scope.resources.some(value => value.startsWith('role:'))
    || grant.scope.categories.some(value => value === 'role.change' || value === 'role.assign');
  if (!delegatedRole && !requestedRole) return null;
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v1' || grant.tier !== 'standard'
    || grant.scope.resources.length !== 1 || !exactRoleResource(scope, grant.scope.resources[0])
    || grant.scope.categories.length !== 2 || !['role.change', 'role.assign'].every(c => grant.scope.categories.includes(c))
    || grant.scope.verbs.length !== 2 || !['compile', 'assign'].every(v => grant.scope.verbs.includes(v))
    || grant.scope.environments.length !== 1
    || ['repo:', 'agent:'].some(prefix => grant.scope.targets.filter(t => t.startsWith(prefix)).length !== 1)
    || !exactWorkspaceTargets(grant.scope.targets, grant.scope.targets.filter(t => t.startsWith('workspace:')).map(t => t.slice(10)))
    || grant.scope.targets.length !== 2 + grant.scope.targets.filter(t => t.startsWith('workspace:')).length || !grant.actionDigest) return 'exact-role-required';
  return null;
}
