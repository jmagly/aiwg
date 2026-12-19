import { captureApprovalIdentity } from './authorization-capture-identity.js';
import { sealNativeCapture } from './authorization-strict-capture.js';
import { readCaptureAuthorizationTrust } from './authorization-capture-trust.js';
// Prepare a v2 role grant for the existing native confirmation recorder.
import { realpath } from 'node:fs/promises';
import { effectSession, openLedger } from '../effects/host.js';
import { grantDelegationFailure } from '../effects/authorization-trust.js';
import { assertAuthorizationGrant, type AuthorizationGrantV2 } from '../effects/authorization-grant.js';
import { payloadDigest } from '../effects/identity.js';
import { compileAccessRole } from '../roles/compile.js';
import { assertRoleDelegation, roleAuthorityScope, roleBindingDigest, RoleAuthorizationError, type RoleAssignment } from '../roles/bundle.js';
import { prepareAuthorizationGrant, authorizationGrantQuestion, type ConfirmationIdentity } from './authorization-capture.js';

export interface RoleGrantProposal extends RoleAssignment {
  roleYaml: string; principal: string; delegationRef: string; expiresAt: string;
}
export async function prepareRoleAuthorizationGrant(projectDir: string, proposal: RoleGrantProposal, identity: ConfirmationIdentity) {
  const role = compileAccessRole(proposal.roleYaml);
  const ledger = openLedger(await effectSession(projectDir, 'custom'));
  const assignment: RoleAssignment = { agent: proposal.agent, repo: proposal.repo, environment: proposal.environment };
  await assertRoleDelegation(ledger, role, assignment, proposal.delegationRef);
  const scope = roleAuthorityScope(role, assignment);
  const prepared = await prepareAuthorizationGrant(projectDir, { categories: ['role.change', 'role.assign'],
    resources: [`role:${role.digest}`], targets: [`repo:${proposal.repo}`, `agent:${proposal.agent}`], environments: scope.environments,
    verbs: ['compile', 'assign'], maxImpact: 'low', expiresAt: proposal.expiresAt }, identity);
  const { keyId } = await captureApprovalIdentity(ledger, 'standard', proposal.delegationRef, proposal.principal);
  const grant: AuthorizationGrantV2 = { ...prepared.grant, apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'standard',
    keyId, signer: { keyId, principal: proposal.principal, delegationRef: proposal.delegationRef }, delegationRef: proposal.delegationRef,
    actionDigest: roleBindingDigest(role, assignment, await realpath(projectDir)) };
  assertAuthorizationGrant(grant);
  const root = await readCaptureAuthorizationTrust(ledger);
  const failure = grantDelegationFailure(root, grant, keyId, ledger.now(), ledger.now());
  if (failure) throw new RoleAuthorizationError(role.name, failure);
  const question = [authorizationGrantQuestion(grant), `Role: ${role.name}. YAML digest: ${role.digest}.`,
    `Signer: ${proposal.principal}. Delegation: ${proposal.delegationRef}.`,
    `Compiled permissions: ${JSON.stringify(role)}.`, 'Exact role YAML:', proposal.roleYaml].join('\n');
  grant.questionDigest = payloadDigest(question);
  await sealNativeCapture(ledger, grant);
  return { grant, question };
}
export { recordConfirmedAuthorizationGrant } from './authorization-capture.js';
export { authorizationExpiryRefusal } from './authorization-expiry.js';
