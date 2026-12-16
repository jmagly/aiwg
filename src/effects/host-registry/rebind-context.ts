// Only an exact protected rebind action can sign at its candidate location under the old accepted authority.
import { join } from 'node:path';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { readFrozenPlan } from './frozen-plan.js';
import { validateRebind, recheckRebindIdentities } from './rebind-validation.js';
import { reboundPolicySources } from './rebind-config.js';
import { acceptedSnapshots } from './trust-maintenance.js';
import { optionalPublic } from './inventory.js';
export function rebindSigningContext(workspace: string, planDigest: string, now: string) {
  const material = readFrozenPlan(planDigest);
  if (material.plan.operation !== 'rebind') throw new Error('REBIND_PLAN_REQUIRED');
  const { plan, before, after, files } = material, paths = accountPaths();
  if (Date.parse(now) < Date.parse(plan.createdAt) || Date.parse(now) - Date.parse(plan.createdAt) > 900_000
    || digest(checkedFile(paths.registry, paths.account.uid)) !== plan.registryBefore || optionalPublic(paths.journal)) throw new Error('REBIND_AUTHORITY_CHANGED');
  validateRebind(material); recheckRebindIdentities(material);
  for (const file of files) if ((optionalPublic(file.path) ? digest(optionalPublic(file.path)!) : null) !== (file.before ? digest(file.before) : null)) throw new Error('REBIND_PREIMAGE_CHANGED');
  for (const input of plan.inputPreimages) if ((optionalPublic(input.path) ? digest(optionalPublic(input.path)!) : null) !== input.digest) throw new Error('REBIND_INPUT_CHANGED');
  const next = after.projects.find(p => p.workspace.path === workspace && plan.affectedProjects.some(a => a.projectId === p.id));
  const old = before.projects.find(p => p.id === next?.id);
  if (!old || !next) throw new Error('REBIND_WORKSPACE_MISMATCH');
  const trust = acceptedSnapshots(old, now);
  for (const [name, bytes] of [['artifact-trust-root.json', trust.rootBytes], ['artifact-trust-state.json', trust.stateBytes]] as const) {
    if (!optionalPublic(join(workspace, '.aiwg/security', name))?.equals(bytes)) throw new Error('REBIND_ACCEPTED_PAIR_CHANGED');
  }
  // The candidate supplies only location/equal-key selectors; root, tuples, floors and policies remain old.
  const project = { ...old, workspace: next.workspace, gitDir: next.gitDir, artifactRoot: next.artifactRoot,
    routine: next.routine, ceilingPreimages: reboundPolicySources(old, next) };
  return { registry: { ...before, providers: after.providers, tools: after.tools }, project, digest: plan.registryBefore!, ...trust, material };
}
