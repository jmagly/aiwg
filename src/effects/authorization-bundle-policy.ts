import { exactWorkspaceTargets } from '../policy/authorization-workspaces.js';
// Offline strict policy is supplied by the verifier, never inferred from a bundle's own root.
import { canonicalJson } from '../security/artifact-trust.js';
import { payloadDigest } from './identity.js';
import type { AuthorizationGrant } from './authorization-grant.js';
export interface AuthorizationBundlePolicy {
  approvalPolicy: 'strict-independent';
  workspace: string;
  workspaces?: string[];
  roleResource?: string;
  assignment?: { agent: string; repo: string; environment: string };
}

export function bundlePolicyFailure(version: string, grant: AuthorizationGrant,
  policy?: AuthorizationBundlePolicy): string | null {
  const modern = grant.apiVersion === 'authorization-grant.aiwg.io/v3';
  if (modern !== (version === 'aiwg.authorization-bundle.v2')) return 'BUNDLE_VERSION_MISMATCH';
  if (policy?.approvalPolicy === 'strict-independent' && !modern) return 'STRICT_APPROVAL_PROOF_REQUIRED';
  if (!modern) return null;
  if (policy?.approvalPolicy !== 'strict-independent') return 'VERIFIER_STRICT_POLICY_REQUIRED';
  const workspaces = grant.scope.targets.filter(t => t.startsWith('workspace:'));
  if (!exactWorkspaceTargets(grant.scope.targets, policy.workspaces ?? [policy.workspace])) return 'WORKSPACE_ASSIGNMENT_MISMATCH';
  const roles = grant.scope.resources.filter(r => r.startsWith('role:'));
  if (policy.roleResource || roles.length) {
    const assignment = policy.assignment;
    if (roles.length !== 1 || roles[0] !== policy.roleResource || !assignment
      || grant.scope.targets.length !== 2 + workspaces.length || ![`agent:${assignment.agent}`, `repo:${assignment.repo}`].every(t => grant.scope.targets.includes(t))
      || grant.scope.environments.length !== 1 || grant.scope.environments[0] !== assignment.environment) return 'ROLE_ASSIGNMENT_MISMATCH';
    if (grant.actionDigest !== payloadDigest(canonicalJson({ roleDigest: roles[0].slice(5),
      assignment: { agent: assignment.agent, repo: assignment.repo, environment: assignment.environment },
      workspace: policy.workspace }))) return 'ROLE_ASSIGNMENT_MISMATCH';
  }
  return null;
}
