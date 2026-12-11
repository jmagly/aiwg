// Attach verified profiles to existing worker execution controls and qualification.
import { isAbsolute } from 'node:path';
import { readFile } from 'node:fs/promises';
import { payloadDigest } from '../effects/identity.js';
import { authorizationReadLedger } from '../policy/authorization-operations.js';
import { readRoleBundle, verifyRoleBundle, RoleAuthorizationError, type RoleAssignment, type RoleBundle } from './bundle.js';
import type { CompiledAccessRole } from './compile.js';
import type { WorkerCommandRequest } from '../serve/worker-command-request.js';
import type { WorkerExecution } from '../config/worker-parallelism.js';
import type { WorkerScope } from '../serve/worker-scope.mjs';
import type { WorkerInvocationDriver } from '../serve/worker-invocation.js';
import type { WorkerResolvedInvocation } from '../mission-protocol/types.js';
export interface WorkerAccessRoleBinding {
  name: string; digest: string; bundlePath: string; bundleDigest: string;
  assignment: RoleAssignment;
}
export const roleWorkerControls = ['tools', 'paths', 'roleGates', 'audit'];
export async function loadWorkerAccessRole(request: WorkerCommandRequest) {
  if (!request.roleBundle) return undefined;
  if (!isAbsolute(request.roleBundle) || !request.agent || !request.repo || !request.environment) {
    throw new RoleAuthorizationError('unknown', '--role-bundle requires an absolute bundle path and --agent, --repo, --environment');
  }
  const assignment = { agent: request.agent, repo: request.repo, environment: request.environment } as RoleAssignment;
  const ledger = await authorizationReadLedger(request.workdir);
  const before = await readFile(request.roleBundle);
  const role = await readRoleBundle(ledger, request.roleBundle, assignment);
  const after = await readFile(request.roleBundle);
  if (!before.equals(after)) throw new RoleAuthorizationError(role.name, 'bundle changed during verification');
  return { role, binding: { name: role.name, digest: role.digest, bundlePath: request.roleBundle,
    bundleDigest: payloadDigest(before), assignment } satisfies WorkerAccessRoleBinding };
}
export function roleWorkerPermissions(role: CompiledAccessRole, base: WorkerExecution, scope: WorkerScope | null): WorkerExecution {
  if (!scope || scope.scopePolicy !== 'reject') throw new RoleAuthorizationError(role.name, 'enforced brief allowedPaths are required (scopePolicy: reject)');
  if (base.sandbox === 'external') throw new RoleAuthorizationError(role.name, 'existing external sandbox cannot be replaced by role permissions');
  const denyTools = [...new Set([...base.denyTools ?? [], ...role.permissions.denyTools ?? []])];
  const allowTools = role.permissions.allowTools!.filter(tool => !denyTools.includes(tool) && (!base.allowTools || base.allowTools.includes(tool)));
  return { ...base, sandbox: base.sandbox === 'read-only' || role.permissions.sandbox === 'read-only' ? 'read-only' : 'workspace-write',
    approval: base.approval ?? role.permissions.approval, allowTools, denyTools,
    // All path lists are conjunctive ceilings, not a union of role and brief grants.
    allowedPaths: role.permissions.allowedPaths, briefAllowedPaths: scope.allowedPaths,
    forbiddenPaths: [...new Set([...base.forbiddenPaths ?? [], ...scope.forbiddenPaths])],
    inheritedAllowedPaths: base.allowedPaths,
    roleName: role.name, blastRadiusCeiling: role.blastRadiusCeiling, gateRequiredFor: role.gates,
    hitlCategories: role.hitlCategories, auditLevel: role.auditLevel };
}
export function assertWorkerRoleControls(role: CompiledAccessRole, driver: WorkerInvocationDriver, invocationProfile: string) {
  const profile = driver.qualification.adapter.invocationProfiles?.[invocationProfile];
  for (const control of roleWorkerControls) {
    const value = profile?.controls[control];
    if (!value || !['native', 'external'].includes(value.support) || !value.mapping || !value.evidence
      || value.support === 'external' && !driver.qualification.boundary?.controls.includes(control)) {
      const reason = value?.support === 'unqualified' && value.mapping ? `: ${value.mapping}` : '';
      throw new RoleAuthorizationError(role.name, `worker cannot enforce ${control}${reason}; qualify an enforcing installation`);
    }
  }
}
export async function recheckWorkerRoleBinding(invocation: Pick<WorkerResolvedInvocation, 'accessRole' | 'cwd' | 'briefPath'>) {
  const binding = invocation.accessRole;
  if (!binding) return;
  if (!invocation.cwd || !invocation.briefPath) throw new RoleAuthorizationError(binding.name, 'worker scope unavailable');
  const ledger = await authorizationReadLedger(invocation.cwd);
  const bytes = await readFile(binding.bundlePath);
  if (payloadDigest(bytes) !== binding.bundleDigest) throw new RoleAuthorizationError(binding.name, 'bundle changed before launch');
  const bundle = JSON.parse(bytes.toString('utf8')) as RoleBundle;
  const role = await verifyRoleBundle(ledger, bundle, binding.assignment);
  if (role.digest !== binding.digest || role.name !== binding.name) throw new RoleAuthorizationError(binding.name, 'role changed before launch');
  return bundle;
}
