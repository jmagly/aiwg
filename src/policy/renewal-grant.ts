import { renewalSigningDigest } from '../effects/host-registry/renewal-signing.js';
// Grant capture and the final signer independently reconstruct the action from protected renewal bytes.
import { renewalForDigest, protectedRenewal } from './renewal-authority.js';
import { acceptedPolicyLayers, hostAction } from '../effects/host-registry/administrative.js';
import { readHostGrantContext } from '../effects/host-registry/grant-policy.js';
import { hitlDigest, hitlPolicyVersion } from './hitl.js';
import type { AuthorizationGrant } from '../effects/authorization-grant.js';
export async function assertRenewalGrant(workspace: string, grant: AuthorizationGrant, now: string) {
  const scoped = renewalSigningDigest(workspace);
  if (scoped && (grant.apiVersion !== 'authorization-grant.aiwg.io/v2' || grant.actionDigest !== scoped)) throw new Error('RENEWAL_UNRELATED_GRANT_REFUSED');
  if (grant.apiVersion !== 'authorization-grant.aiwg.io/v2' || !grant.actionDigest) return;
  const material = renewalForDigest(grant.actionDigest!); if (!material) return;
  const context = readHostGrantContext(workspace, now), project = context.project;
  const affected = material.plan.affectedProjects.find(p => p.projectId === project.id);
  if (!affected) throw new Error('RENEWAL_GRANT_CONSUMER_MISMATCH');
  const layers = await acceptedPolicyLayers(project);
  const action = { ...hostAction(project, 'admin.policy.write', grant.actionDigest!, affected.resources), policyRenewal: material.plan.renewal! };
  protectedRenewal(action, layers, now);
  if (hitlPolicyVersion(layers) !== grant.policyVersion || Date.parse(grant.createdAt) < Date.parse(material.plan.createdAt)
    || grant.scope.categories.join() !== action.category || grant.scope.verbs.join() !== 'write'
    || grant.scope.environments.join() !== 'local' || hitlDigest([...grant.scope.resources].sort()) !== hitlDigest(action.resources)
    || grant.scope.targets.filter(t => t.startsWith('repo:')).join() !== action.target) throw new Error('RENEWAL_GRANT_DESCRIPTOR_MISMATCH');
  return { material, layers };
}
