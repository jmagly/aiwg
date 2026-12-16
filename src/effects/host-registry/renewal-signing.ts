import { validHitlAction } from '../../policy/hitl.js';
import { maintenancePlan, withTrustMaintenance, assertMaintenanceAction } from './trust-maintenance.js';
// Only trusted action owners enter this scope; each private access revalidates the protected renewal.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFrozenPlan } from './frozen-plan.js';
import { validateRenewal } from './renewal-validation.js';
import { readHostGrantContext } from './grant-policy.js';
import { acceptedPolicyLayers, hostAction } from './administrative.js';
import { protectedRenewal } from '../../policy/renewal-authority.js';
import type { HitlAction } from '../../policy/hitl-types.js';
const authority = new AsyncLocalStorage<{ workspace: string; digest: string }>();
export function renewalSigningDigest(workspace: string): string | undefined {
  const scope = authority.getStore(); return scope?.workspace === workspace ? scope.digest : undefined;
}
export async function currentRenewalAuthority(workspace: string): Promise<boolean> {
  const scope = authority.getStore(); if (scope?.workspace !== workspace) return false;
  const material = readFrozenPlan(scope.digest), now = new Date().toISOString();
  validateRenewal(material, now);
  const project = readHostGrantContext(workspace, now).project;
  const affected = material.plan.affectedProjects.find(p => p.projectId === project.id);
  if (!affected) throw new Error('RENEWAL_CONSUMER_MISMATCH');
  const action = { ...hostAction(project, 'admin.policy.write', scope.digest, affected.resources), policyRenewal: material.plan.renewal! };
  protectedRenewal(action, await acceptedPolicyLayers(project), now); return true;
}
export async function withRenewalSigning<T>(workspace: string, digest: string, run: () => Promise<T>): Promise<T> {
  if (maintenancePlan(digest)) return withTrustMaintenance(workspace, digest, run);
  return authority.run({ workspace, digest }, async () => { await currentRenewalAuthority(workspace); return run(); });
}
export async function withRenewalAction<T>(workspace: string, action: unknown, run: () => Promise<T>): Promise<T> {
  if (!validHitlAction(action)) return run();
  const descriptor = action as HitlAction;
  if (!descriptor?.policyRenewal) return descriptor?.inputDigest && maintenancePlan(descriptor.inputDigest) ? withTrustMaintenance(workspace, descriptor.inputDigest, () => { assertMaintenanceAction(workspace, descriptor); return run(); }) : run();
  const project = readHostGrantContext(workspace, new Date().toISOString()).project;
  protectedRenewal(descriptor, await acceptedPolicyLayers(project), new Date().toISOString());
  return withRenewalSigning(workspace, descriptor.inputDigest!, run);
}
