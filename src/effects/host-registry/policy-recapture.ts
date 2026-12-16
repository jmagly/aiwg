// Explicit recapture reviews changed bytes against protected snapshots under the old accepted policy.
import { canonicalBytes } from './json.mjs';
import { join } from 'node:path';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { readJevRegistry } from './store.mjs';
import { optionalPublic } from './inventory.js';
import { immutableSnapshot } from './immutable-snapshot.js';
import { projectControlPath } from '../../config/project-artifacts.js';
import { oldRebindLayers } from './rebind-config.js';
import { administrativeReadiness, policyLayers } from './administrative.js';
import { acceptedSnapshots } from './trust-maintenance.js';
import { refuseDeadConsumers } from './dead-consumers.js';
import { newPlan, objectDigest, sealOperation, type PreparedOperation, type MutationFile } from './operation.js';
import { absolute, onlyFlags, type RegistryArgs } from './arguments.js';
import type { RebindMaterial } from './rebind-validation.js';
export function isPolicyRecapture(material: RebindMaterial): boolean {
  return material.plan.operation === 'policy-write' && material.files.some(file => material.before.projects.some(p => p.ceilingPreimages.some(s => s.sourcePath === file.path && file.before && digest(file.before) !== s.digest)));
}
export function validatePolicyRecapture(material: RebindMaterial): void {
  const { plan, before, after, files } = material;
  if (plan.operation !== 'policy-write' || plan.renewal || plan.rebind || plan.retirement || plan.acceptForward) throw new Error('RECAPTURE_MIXED_OPERATION_REFUSED');
  const sources = files.filter(file => before.projects.some(p => p.ceilingPreimages.some(s => s.sourcePath === file.path)));
  if (!sources.length || sources.some(file => !file.before || !file.after || !file.before.equals(file.after))) throw new Error('RECAPTURE_SOURCE_WRITE_REFUSED');
  const consumers = before.projects.filter(p => p.ceilingPreimages.some(s => sources.some(f => f.path === s.sourcePath)));
  if (!consumers.some(p => p.id === plan.projectId) || objectDigest(consumers.map(p => p.id).sort()) !== objectDigest(plan.affectedProjects.map(p => p.projectId).sort())) throw new Error('RECAPTURE_CONSUMER_CLOSURE_CHANGED');
  const expected = structuredClone(before); expected.revision++;
  const snapshots = new Set<string>();
  for (const p of consumers) {
    const next = expected.projects.find(row => row.id === p.id)!;
    for (const source of p.ceilingPreimages) {
      const snapshot = checkedFile(join(accountPaths().security, 'policies', source.digest.slice(7) + '.json'), accountPaths().account.uid);
      if (digest(snapshot) !== source.digest) throw new Error('HOST_POLICY_SNAPSHOT_INVALID');
      const live = optionalPublic(source.sourcePath), file = sources.find(f => f.path === source.sourcePath);
      if (!live || (file ? !live.equals(file.before!) : digest(live) !== source.digest)) throw new Error('RECAPTURE_PREIMAGE_CHANGED');
    }
    for (const source of next.ceilingPreimages) {
      const file = sources.find(f => f.path === source.sourcePath); if (!file) continue;
      const old = checkedFile(join(accountPaths().security, 'policies', source.digest.slice(7) + '.json'), accountPaths().account.uid);
      if (digest(old) !== source.digest) throw new Error('HOST_POLICY_SNAPSHOT_INVALID');
      const a = JSON.parse(old.toString()), b = JSON.parse(file.after!.toString());
      if (['effects', 'rules'].some(owner => objectDigest(a[owner] ?? null) !== objectDigest(b[owner] ?? null))) throw new Error('RECAPTURE_OTHER_OWNER_CHANGED');
      source.digest = digest(file.after!);
      const path = join(accountPaths().security, 'policies', source.digest.slice(7) + '.json'); snapshots.add(path);
      if (!files.some(f => f.path === path && f.after?.equals(file.after!))) throw new Error('RECAPTURE_SNAPSHOT_MISSING');
    }
    const affected = plan.affectedProjects.find(a => a.projectId === p.id)!;
    const resources = p.ceilingPreimages.filter(s => sources.some(f => f.path === s.sourcePath)).map(s => 'host:effect-policy:' + s.sourceId).sort();
    if (affected.beforeRecordDigest !== objectDigest(p) || affected.afterRecordDigest !== objectDigest(next) || affected.categories.join() !== 'admin.policy.write'
      || objectDigest(affected.resources) !== objectDigest(resources)) throw new Error('RECAPTURE_SCOPE_CHANGED');
  }
  if (plan.registryBefore !== digest(canonicalBytes(before)) || plan.registryAfter !== digest(canonicalBytes(after)) || objectDigest(expected) !== objectDigest(after) || plan.categories.join() !== 'admin.policy.write'
    || objectDigest(plan.resources) !== objectDigest([...new Set(plan.affectedProjects.flatMap(a => a.resources))].sort())) throw new Error('RECAPTURE_MIXED_REGISTRY_REFUSED');
  if (files.some(f => !sources.includes(f) && !snapshots.has(f.path))) throw new Error('RECAPTURE_EXTRA_PUBLICATION_REFUSED');
}
export async function recheckPolicyRecapture(prepared: PreparedOperation): Promise<void> {
  validatePolicyRecapture({ plan: prepared.plan, before: prepared.view!.registry, after: prepared.registry, files: prepared.files });
  for (const a of prepared.plan.affectedProjects) {
    const old = prepared.view!.registry.projects.find(p => p.id === a.projectId)!, next = prepared.registry.projects.find(p => p.id === a.projectId)!;
    const layers = await policyLayers(old.workspace.path), accepted = oldRebindLayers(old, old);
    if (objectDigest(layers.map(l => l.source)) !== objectDigest(accepted.map(l => l.source))) throw new Error('HOST_POLICY_TOPOLOGY_CHANGED');
    const trust = acceptedSnapshots(old);
    for (const [name, bytes] of [['artifact-trust-root.json', trust.rootBytes], ['artifact-trust-state.json', trust.stateBytes]] as const) {
      if (!optionalPublic(projectControlPath(old.workspace.path, 'security/' + name))?.equals(bytes)) throw new Error('HOST_ROOT_MISMATCH');
    }
    if ((await administrativeReadiness(old.workspace.path, trust.root, next, prepared.registry, layers)).some(path => !path.usable)) throw new Error('POLICY_LAST_MAINTENANCE_PATH_REFUSED');
  }
}
export async function preparePolicyRecapture(args: RegistryArgs): Promise<PreparedOperation> {
  onlyFlags(args, ['workspace', 'interactive', 'grant', 'authorize']);
  if (args.groups.length || args.delegations.length) throw new Error('RECAPTURE_GROUPS_REFUSED');
  const view = await readJevRegistry(), workspace = absolute(args, 'workspace');
  const primary = view?.registry.projects.find(p => p.workspace.path === workspace);
  if (!view || !primary) throw new Error('HOST_PROJECT_NOT_ENROLLED');
  const changed = primary.ceilingPreimages.filter(s => { const bytes = optionalPublic(s.sourcePath); if (!bytes) throw new Error('HOST_POLICY_SOURCE_MISSING'); return digest(bytes) !== s.digest; });
  if (!changed.length) throw new Error('RECAPTURE_NO_CHANGED_SOURCES');
  const consumers = view.registry.projects.filter(p => p.ceilingPreimages.some(s => changed.some(c => c.sourcePath === s.sourcePath)));
  refuseDeadConsumers(consumers, view.digest, view.registry);
  const registry = structuredClone(view.registry); registry.revision++;
  const files: MutationFile[] = changed.map(s => { const bytes = optionalPublic(s.sourcePath)!; return { path: s.sourcePath, before: bytes, after: bytes }; });
  for (const p of consumers) for (const source of registry.projects.find(row => row.id === p.id)!.ceilingPreimages) {
    const file = files.find(f => f.path === source.sourcePath); if (!file) continue;
    source.digest = digest(file.after!);
    const path = join(accountPaths().security, 'policies', source.digest.slice(7) + '.json');
    if (!files.some(f => f.path === path)) files.push(immutableSnapshot(path, file.after!));
  }
  const project = registry.projects.find(p => p.id === primary.id)!;
  const plan = newPlan('policy-write', project, view, registry, ''); plan.categories = ['admin.policy.write'];
  plan.affectedProjects = consumers.map(p => ({ projectId: p.id, beforeRecordDigest: objectDigest(p), afterRecordDigest: objectDigest(registry.projects.find(row => row.id === p.id)), categories: plan.categories,
    resources: p.ceilingPreimages.filter(s => changed.some(c => c.sourcePath === s.sourcePath)).map(s => 'host:effect-policy:' + s.sourceId).sort() }));
  plan.resources = [...new Set(plan.affectedProjects.flatMap(p => p.resources))].sort();
  plan.policyPreimages = [...new Map(consumers.flatMap(p => p.ceilingPreimages).map(s => [objectDigest(s), s])).values()];
  const prepared: PreparedOperation = { view, registry, project, plan, files, recheck: async () => recheckPolicyRecapture(prepared) };
  sealOperation(prepared); await prepared.recheck(); policyRecaptureDiff({ plan, before: view.registry, after: registry, files }); return prepared;
}
export function policyRecaptureDiff(material: RebindMaterial): string {
  const diff = material.files.flatMap(file => {
    const source = material.before.projects.flatMap(p => p.ceilingPreimages).find(s => s.sourcePath === file.path);
    if (!source || !file.after) return [];
    const before = checkedFile(join(accountPaths().security, 'policies', source.digest.slice(7) + '.json'), accountPaths().account.uid);
    const after = file.after; let start = 0, end = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    while (end < before.length - start && end < after.length - start && before[before.length - end - 1] === after[after.length - end - 1]) end++;
    return [`Byte diff ${file.path} at offset ${start}; ${end} unchanged trailing bytes\n- snapshot ${digest(before)} (${before.length} bytes), changed bytes (hex): ${before.subarray(start, before.length - end).toString('hex')}\n+ live ${digest(after)} (${after.length} bytes), changed bytes (hex): ${after.subarray(start, after.length - end).toString('hex')}`];
  }).join('\n');
  if (diff.length > 16384) throw new Error('RECAPTURE_DIFF_LIMIT: restore the protected snapshot and apply smaller reviewed config changes');
  return diff;
}
