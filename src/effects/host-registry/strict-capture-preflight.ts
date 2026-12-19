// Exercise real native capture preparation against the candidate authority without permitting a signature.
import { withCapturePreparation } from '../../policy/authorization-prepare-context.js';
import { prepareAuthorizationGrant, type GrantProposal } from '../../policy/authorization-capture.js';
import { sealNativeCapture } from '../../policy/authorization-strict-capture.js';
import { captureApprovalIdentity } from '../../policy/authorization-capture-identity.js';
import { effectSession, openLedger } from '../host.js';
import { grantDelegationFailure } from '../authorization-trust.js';
import { assertAuthorizationGrant, type AuthorizationGrantV2 } from '../authorization-grant.js';
import { payloadDigest } from '../identity.js';
import { objectDigest } from './operation.js';
import { hostAction } from './administrative.js';
import type { ArtifactTrustRoot } from '../../security/artifact-trust.js';
import type { HostProject, HostRegistry } from './schema-types.js';
export async function preflightStrictCapture(project: HostProject, registry: HostRegistry, root: ArtifactTrustRoot): Promise<void> {
  const workspace = project.workspace.path;
  await withCapturePreparation(workspace, { project, registry, root, digest: objectDigest(registry) }, async () => {
    for (const tuple of project.approvals.filter(t => t.mode === 'independent')) {
      let failure: unknown;
      for (const delegationRef of tuple.delegationIds) {
        try {
          const scope = root.signed.delegations.find(d => d.id === delegationRef)?.authorizationScope;
          if (!scope) throw new Error('APPROVAL_DELEGATION_SCOPE_REQUIRED');
          const privileged = tuple.tier !== 'standard', role = !privileged && scope.resources.some(r => r.startsWith('role:'));
          const category = privileged ? scope.categories.find(c => c.startsWith('admin.')) ?? 'admin.effect-keys.write'
            : scope.categories.find(c => c !== '*' && !c.startsWith('admin.')) ?? 'repo.read';
          const repo = scope.repos.find(r => r !== '*') ?? project.project;
          const action = hostAction(project, category, payloadDigest('strict-capture-preflight'));
          const proposal: GrantProposal = { categories: role ? ['role.change', 'role.assign'] : [category], targets: [`repo:${repo}`, ...(role ? ['agent:preflight'] : [])],
            environments: [scope.environments.find(e => e !== '*') ?? 'local'],
            resources: role ? [scope.resources.find(r => r.startsWith('role:'))!] : privileged ? action.resources : [scope.resources.find(r => r !== '*') ?? 'docs/preflight'],
            verbs: role ? ['compile', 'assign'] : [privileged ? 'write' : category.split('.').at(-1)!],
            tier: tuple.tier, principal: tuple.principal, delegationRef, maxImpact: privileged ? 'medium' : 'low',
            expiresAt: new Date(Date.now() + 1000).toISOString(), ...(privileged ? { actionDigest: action.inputDigest, reason: 'Strict enrollment capture preflight' } : {}) };
          const prepared = await prepareAuthorizationGrant(workspace, proposal, { id: 'preflight', sessionId: 'preflight' });
          if (role) {
            const ledger = openLedger(await effectSession(workspace, 'custom'));
            const { keyId } = await captureApprovalIdentity(ledger, 'standard', delegationRef, tuple.principal);
            const grant: AuthorizationGrantV2 = { ...prepared.grant, apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'standard',
              keyId, signer: { keyId, principal: tuple.principal, delegationRef }, delegationRef, actionDigest: payloadDigest('preflight-role') };
            assertAuthorizationGrant(grant);
            const reason = grantDelegationFailure(root, grant, keyId, ledger.now(), ledger.now());
            if (reason) throw new Error(reason);
            await sealNativeCapture(ledger, grant);
          }
          failure = undefined; break;
        } catch (error) { failure = error; }
      }
      if (failure || !tuple.delegationIds.length) throw new Error(`STRICT_CAPTURE_PREFLIGHT_FAILED: ${tuple.principal}/${tuple.tier}: ${failure instanceof Error ? failure.message : 'no usable delegation'}`);
    }
  });
}
