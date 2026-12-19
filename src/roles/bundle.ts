import { loadHitlLayers } from '../policy/hitl-config.js';
import { exactWorkspaceTargets, layeredWorkspaces } from '../policy/authorization-workspaces.js';
import { requiresHostAcceptance } from '../effects/host-registry/host-acceptance.js';
// Role bundles reference the existing signed grant ledger, never a second authorization store.
import { realpath, readFile } from 'node:fs/promises';
import { authorizationEntries } from '../policy/authorization-operations.js';
import { canonicalJson } from '../security/artifact-trust.js';
import { authorizationScopeContains, type AuthorizationDelegationScope } from '../security/authorization-scope.js';
import { exactRoleResource } from '../security/exact-role-authority.js';
import { readHostGrantContext } from '../effects/host-registry/grant-policy.js';
import { readAuthorizationTrust } from '../effects/authorization-trust.js';
import { refreshDurableAuthorization } from '../policy/hitl-durable-store.js';
import { isEffectSchemaValid } from '../effects/schema.js';
import type { EffectLedger } from '../effects/ledger.js';
import { payloadDigest } from '../effects/identity.js';
import { compileAccessRole, type CompiledAccessRole } from './compile.js';

export interface RoleAssignment { agent: string; repo: string; environment: 'local' | 'development' | 'test' | 'testnet' }
export interface RoleBundle {
  apiVersion: 'role-bundle.aiwg.io/v1'; roleYaml: string; roleDigest: string;
  assignment: RoleAssignment; workspace: string;
  grantId: string; effectId: string; recordHash: string;
  signer: { keyId: string; principal: string; delegationRef?: string }; delegationRef: string;
}
export class RoleAuthorizationError extends Error {
  constructor(readonly role: string, readonly reason: string) { super(`Role '${role}': ${reason}`); }
}
export const roleBindingDigest = (role: CompiledAccessRole, assignment: RoleAssignment, workspace: string) =>
  payloadDigest(canonicalJson({ roleDigest: role.digest, assignment, workspace }));
export function roleAuthorityScope(role: CompiledAccessRole, assignment: RoleAssignment): AuthorizationDelegationScope {
  return { tiers: ['standard'], categories: ['role.change', 'role.assign', ...role.hitlCategories,
    ...role.permissions.allowTools!.map(tool => `role.tool.${tool.toLowerCase()}`), `role.blast.${role.blastRadiusCeiling}`],
    repos: [assignment.repo], environments: [assignment.environment],
    resources: [`role:${role.digest}`, ...role.permissions.allowedPaths!.map(path => path === '**' ? '*' : path.replace(/\*\*$/, '*'))] };
}
export async function assertRoleDelegation(ledger: EffectLedger, role: CompiledAccessRole, assignment: RoleAssignment, delegationRef: string) {
  const root = requiresHostAcceptance(ledger) ? readHostGrantContext(ledger.projectDir, ledger.now()).root : await readAuthorizationTrust(ledger.projectDir, ledger.now());
  const delegation = root.signed.delegations.find(entry => entry.id === delegationRef);
  if (!delegation) throw new RoleAuthorizationError(role.name, `unknown delegation '${delegationRef}'`);
  if (!exactRoleResource(delegation.authorizationScope, `role:${role.digest}`)
    || !delegation.authorizationScope || !authorizationScopeContains(delegation.authorizationScope, roleAuthorityScope(role, assignment))) {
    // admin-action consumes a single-use receipt; recurring bundle verification needs a
    // durable widening attestation with revocation/expiry semantics before it can reuse it.
    throw new RoleAuthorizationError(role.name, 'authorization-tier-unavailable: delegation does not bind this role and assignment or its permissions; narrow the role, or extend the delegation in a new signed trust root');
  }
}
export async function compileRoleBundle(ledger: EffectLedger, roleYaml: string, assignment: RoleAssignment, grantId: string): Promise<RoleBundle> {
  assignment = { agent: assignment.agent, repo: assignment.repo, environment: assignment.environment };
  const role = compileAccessRole(roleYaml);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,255}$/.test(assignment.agent)
    || !assignment.repo || !['local', 'development', 'test', 'testnet'].includes(assignment.environment)) {
    throw new RoleAuthorizationError(role.name, 'invalid assignment');
  }
  const workspace = await realpath(ledger.projectDir);
  const layers = (await loadHitlLayers(ledger.projectDir)).layers;
  const read = (await refreshDurableAuthorization(ledger, { now: ledger.now(), layers })).durableAuthorization!;
  if (read.historyUnavailable) throw new RoleAuthorizationError(role.name, 'authorization history unavailable');
  if (read.failures.length) throw new RoleAuthorizationError(role.name, 'authorization ledger invalid');
  const entry = authorizationEntries(read.grants, Date.parse(ledger.now())).find(entry => entry.grant.grantId === grantId && entry.status === 'active');
  const grant = entry?.grant;
  if (!entry || !grant || grant.apiVersion === 'authorization-grant.aiwg.io/v1') throw new RoleAuthorizationError(role.name, 'active signer-bound grant required');
  if (grant.tier !== 'standard') throw new RoleAuthorizationError(role.name, 'authorization-tier-unavailable');
  await assertRoleDelegation(ledger, role, assignment, grant.delegationRef);
  if (grant.actionDigest !== roleBindingDigest(role, assignment, workspace)
    || grant.scope.categories.length !== 2 || !['role.change', 'role.assign'].every(category => grant.scope.categories.includes(category))
    || grant.scope.resources.length !== 1 || grant.scope.resources[0] !== `role:${role.digest}`
    || !exactWorkspaceTargets(grant.scope.targets, layeredWorkspaces(workspace, layers))
    || ![`repo:${assignment.repo}`, `agent:${assignment.agent}`].every(target => grant.scope.targets.includes(target))
    || !grant.scope.environments.includes(assignment.environment)
    || grant.scope.verbs.length !== 2 || !['compile', 'assign'].every(verb => grant.scope.verbs.includes(verb))
    || grant.constraints.conditions.length || grant.constraints.maxUses !== undefined
    || !grant.provenance.nativeEventRef || !grant.grantedBy.authenticationRef.startsWith('mcp-elicitation:')) {
    throw new RoleAuthorizationError(role.name, 'grant does not bind this role and assignment');
  }
  const bundle: RoleBundle = { apiVersion: 'role-bundle.aiwg.io/v1', roleYaml, roleDigest: role.digest, assignment, workspace,
    grantId, effectId: entry.effectId, recordHash: entry.recordHash, signer: grant.signer, delegationRef: grant.delegationRef };
  if (!isEffectSchemaValid('roleBundle', bundle)) throw new RoleAuthorizationError(role.name, 'invalid role bundle');
  return bundle;
}
export async function verifyRoleBundle(ledger: EffectLedger, input: unknown, assignment: RoleAssignment): Promise<CompiledAccessRole> {
  if (!isEffectSchemaValid('roleBundle', input)) throw new RoleAuthorizationError('unknown', 'invalid role bundle');
  const bundle = input as RoleBundle;
  const role = compileAccessRole(bundle.roleYaml);
  if (canonicalJson(bundle.assignment) !== canonicalJson(assignment) || bundle.roleDigest !== role.digest) {
    throw new RoleAuthorizationError(role.name, 'bundle digest or assignment mismatch');
  }
  const expected = await compileRoleBundle(ledger, bundle.roleYaml, assignment, bundle.grantId);
  if (canonicalJson(expected) !== canonicalJson(bundle)) throw new RoleAuthorizationError(role.name, 'signed bundle binding mismatch');
  return role;
}
export async function readRoleBundle(ledger: EffectLedger, file: string, assignment: RoleAssignment) {
  try { return await verifyRoleBundle(ledger, JSON.parse(await readFile(file, 'utf8')), assignment); }
  catch (error) {
    if (error instanceof RoleAuthorizationError) throw error;
    throw new RoleAuthorizationError('unknown', 'bundle verification unavailable');
  }
}
