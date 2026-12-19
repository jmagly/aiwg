import { assertEmergencyRootSeparation } from './strict-key-separation.js';
import { isPolicyRecapture, validatePolicyRecapture } from './policy-recapture.js';
// Exact protected state-repair/forward-update actions may use old accepted snapshots while live files differ.
import { hostAction, categoryResources } from './administrative.js';
import type { HitlAction } from '../../policy/hitl-types.js';
import { rebindSigningContext } from './rebind-context.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { projectControlPath } from '../../config/project-artifacts.js';
import { readPublicHostContext } from '../../security/trust-host-read.mjs';
import { bootstrapCurrentTrustRoot } from './current-root.js';
import { parsePublicTrustState } from './trust-state.js';
import { verifyRootTransition, sha256, canonicalJson } from '../../security/artifact-trust.js';
import { inspectionProgress, validateNextBody } from '../../security/trust-authoring.js';
import { readFrozenPlan } from './frozen-plan.js';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { optionalPublic } from './inventory.js';
import { hitlDigest } from '../../policy/hitl.js';
import type { HostProject } from './schema-types.js';
import type { AuthorizationGrant } from '../authorization-grant.js';
const active = new AsyncLocalStorage<{ workspace: string; planDigest: string }>();
export function acceptedSnapshots(project: HostProject, now = new Date().toISOString()) {
  const paths = accountPaths(), accepted = project.acceptedRoot;
  if (!accepted || !project.acceptedStateDigest) throw new Error('ACCEPTED_TRUST_SNAPSHOTS_REQUIRED');
  const rootBytes = checkedFile(join(paths.security, 'roots', `${accepted.rootSha256}.json`), paths.account.uid, 32 * 1024 * 1024);
  const stateBytes = checkedFile(join(paths.security, 'states', `${project.acceptedStateDigest.slice(7)}.json`), paths.account.uid, 32 * 1024 * 1024);
  const root = bootstrapCurrentTrustRoot(rootBytes, accepted.rootSha256, 'accepted', now).root, state = parsePublicTrustState(stateBytes);
  if (digest(stateBytes) !== project.acceptedStateDigest || root.signed.version !== accepted.version || state.rootVersion !== accepted.version
    || state.rootSha256 !== accepted.rootSha256 || Date.parse(state.trustedTime) > Date.parse(now)) throw new Error('ACCEPTED_TRUST_SNAPSHOT_INVALID');
  return { rootBytes, stateBytes, root, state };
}
export function maintenancePlan(planDigest: string) {
  try {
    const material = readFrozenPlan(planDigest);
    return isPolicyRecapture(material) || material.plan.operation === 'rebind' || material.plan.operation === 'repair-state' || material.plan.operation === 'update' && material.plan.acceptForward ? material : null;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
export function maintenanceContext(workspace: string, now = new Date().toISOString()) {
  const scope = active.getStore(); if (!scope || scope.workspace !== workspace) return null;
  const material = maintenancePlan(scope.planDigest); if (!material) throw new Error('TRUST_MAINTENANCE_PLAN_REQUIRED');
  if (material.plan.operation === 'rebind') return rebindSigningContext(workspace, scope.planDigest, now);
  const { plan, before, after, files } = material, context = readPublicHostContext(workspace, true)!;
  if (isPolicyRecapture(material)) {
    validatePolicyRecapture(material);
    if (Date.parse(now) < Date.parse(plan.createdAt) || Date.parse(now) - Date.parse(plan.createdAt) > 900_000
      || context.digest !== plan.registryBefore || hitlDigest(before) !== hitlDigest(context.registry)
      || !plan.affectedProjects.some(a => a.projectId === context.project.id)) throw new Error('RECAPTURE_AUTHORITY_CHANGED');
    for (const file of files) if ((optionalPublic(file.path) ? digest(optionalPublic(file.path)!) : null) !== (file.before ? digest(file.before) : null)) throw new Error('RECAPTURE_PREIMAGE_CHANGED');
    const trust = acceptedSnapshots(context.project, now);
    for (const [name, bytes] of [['artifact-trust-root.json', trust.rootBytes], ['artifact-trust-state.json', trust.stateBytes]] as const) {
      if (!optionalPublic(projectControlPath(workspace, 'security/' + name))?.equals(bytes)) throw new Error('HOST_ROOT_MISMATCH');
    }
    return { ...context, ...trust, material };
  }
  if (Date.parse(now) < Date.parse(plan.createdAt) || Date.parse(now) - Date.parse(plan.createdAt) > 900_000
    || context.digest !== plan.registryBefore || hitlDigest(before) !== hitlDigest(context.registry)
    || plan.projectId !== context.project.id || plan.affectedProjects.length !== 1 || plan.categories.join() !== 'admin.delegation.write') throw new Error('TRUST_MAINTENANCE_PLAN_CHANGED');
  const old = acceptedSnapshots(context.project, now);
  for (const file of files) {
    const live = optionalPublic(file.path);
    if ((live ? digest(live) : null) !== (file.before ? digest(file.before) : null)) throw new Error('TRUST_MAINTENANCE_PREIMAGE_CHANGED');
  }
  const rootPath = projectControlPath(workspace, 'security/artifact-trust-root.json'), statePath = projectControlPath(workspace, 'security/artifact-trust-state.json');
  const root = files.find(file => file.path === rootPath)?.after ?? optionalPublic(rootPath), state = files.find(file => file.path === statePath)?.after;
  const next = after.projects.find(p => p.id === context.project.id);
  if (!root || !state || !next?.acceptedRoot || digest(state) !== next.acceptedStateDigest || sha256(root) !== next.acceptedRoot.rootSha256) throw new Error('TRUST_MAINTENANCE_CANDIDATE_INVALID');
  if (plan.acceptForward) {
    const candidate = bootstrapCurrentTrustRoot(root, next.acceptedRoot.rootSha256, 'candidate', now).root;
    assertEmergencyRootSeparation(after, candidate);
    validateNextBody(old.root, candidate.signed);
    if (inspectionProgress(candidate, old.root).missingPossession.length) throw new Error('ROOT_MEMBER_POSSESSION_REQUIRED');
    verifyRootTransition(old.rootBytes, root, old.state, now);
  } else if (!root.equals(old.rootBytes) || canonicalJson(next.acceptedRoot) !== canonicalJson(context.project.acceptedRoot)) throw new Error('STATE_REPAIR_ROOT_CHANGED');
  const expected = structuredClone(before); expected.revision++;
  const row = expected.projects.find(p => p.id === context.project.id)!;
  row.acceptedRoot = next.acceptedRoot; row.acceptedStateDigest = next.acceptedStateDigest;
  if (hitlDigest(expected) !== hitlDigest(after)) throw new Error('TRUST_MAINTENANCE_MIXED_AUTHORITY_REFUSED');
  return { ...context, ...old, material };
}
export async function withTrustMaintenance<T>(workspace: string, digest: string, run: () => Promise<T>): Promise<T> {
  return active.run({ workspace, planDigest: digest }, async () => { maintenanceContext(workspace); return run(); });
}
export function assertMaintenanceGrant(workspace: string, grant: AuthorizationGrant, now: string) {
  const context = maintenanceContext(workspace, now);
  if (!context && (grant.apiVersion === 'authorization-grant.aiwg.io/v1' || !grant.actionDigest || !maintenancePlan(grant.actionDigest))) return;
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v1' || grant.actionDigest !== (context ? hitlDigest(context.material.plan) : null)
    || !context || !context.material.plan.affectedProjects.some(a => a.projectId === context.project.id && grant.scope.categories.length === 1 && a.categories.includes(grant.scope.categories[0]))
    || grant.scope.verbs.join() !== 'write' || grant.scope.targets.filter(t => t.startsWith('repo:')).join() !== `repo:${context.project.project}`
    || hitlDigest([...grant.scope.resources].sort()) !== hitlDigest(categoryResources(grant.scope.categories[0], context.material.plan.affectedProjects.find(a => a.projectId === context.project.id)!.resources).sort())
    || Date.parse(grant.createdAt) < Date.parse(context.material.plan.createdAt)) throw new Error('TRUST_MAINTENANCE_GRANT_SCOPE_REFUSED');
}

export function assertMaintenanceAction(workspace: string, action: HitlAction): void {
  const context = maintenanceContext(workspace);
  if (!context || context.material.plan.operation !== 'rebind' && !isPolicyRecapture(context.material)) return;
  const affected = context.material.plan.affectedProjects.find(p => p.projectId === context.project.id)!;
  if (!affected.categories.includes(action.category) || hitlDigest(action) !== hitlDigest(hostAction(context.project, action.category, hitlDigest(context.material.plan), categoryResources(action.category, affected.resources)))) throw new Error('REBIND_ACTION_SCOPE_REFUSED');
}
