// Builds the exact native approval scope; expiry, impact and use limits are deliberately separate.
import { canonicalWorkspaces } from './authorization-workspaces.js';
import { payloadDigest } from '../effects/identity.js';
import type { AuthorizationGrant } from '../effects/authorization-grant.js';
export type AuthorizationScopeInput = AuthorizationGrant['scope'];
export function authorizationScope(proposal: AuthorizationScopeInput, workspaces: string[]): AuthorizationScopeInput {
  return { categories: [...proposal.categories],
    targets: [...new Set(proposal.targets.filter(target => !target.startsWith('workspace:'))), ...canonicalWorkspaces(workspaces).map(path => `workspace:${path}`)],
    environments: [...proposal.environments], resources: [...proposal.resources], verbs: [...proposal.verbs] };
}
export const authorizationScopeDigest = (scope: AuthorizationScopeInput): string => payloadDigest(JSON.stringify(scope));
