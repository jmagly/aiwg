import { isToolRepin, validateToolRepin } from './native-tool-repin.js';
// Reconstruct the closed rebind diff for preview, final writer and crash recovery.
import { join } from 'node:path';
import { configPaths, configWithoutSelector, selectorCandidate, refreshRebindPolicies, oldRebindLayers } from './rebind-config.js';
import { assertWorkspaceIdentity, observedDirectory } from './workspace-identity.mjs';
import { canonicalBytes } from './json.mjs';
import { accountPaths, digest } from './files.mjs';
import { optionalPublic } from './inventory.js';
import { objectDigest, type PreparedOperation } from './operation.js';
import { administrativeReadiness, policyLayers } from './administrative.js';
import { acceptedSnapshots } from './trust-maintenance.js';
import { assertArchiveIntact } from './history.js';
import { assertCredentialKeySeparation } from './credential-key-separation.js';
import type { FrozenPlan } from './frozen-plan.js';
export type RebindMaterial = Pick<FrozenPlan, 'plan' | 'before' | 'after' | 'files'>;
export function recheckRebindIdentities(material: RebindMaterial): void {
  const { plan, before, after } = material;
  if (!plan.rebind || plan.operation !== 'rebind') throw new Error('REBIND_PLAN_REQUIRED');
  const paths = [...new Set(plan.affectedProjects.flatMap(affected => {
    const row = before.projects.find(p => p.id === affected.projectId);
    if (!row) throw new Error('REBIND_UNKNOWN_CONSUMER');
    return [row.workspace, row.gitDir, row.artifactRoot].flatMap(d => d ? [d.path] : []);
  }))].sort();
  if (objectDigest(paths) !== objectDigest(plan.rebind.previousIdentities.map(i => i.path).sort())) throw new Error('REBIND_IDENTITY_CLOSURE_CHANGED');
  for (const observed of plan.rebind.previousIdentities) {
    if (objectDigest(observedDirectory(observed.path)) !== objectDigest(observed.identity)) throw new Error('REBIND_PREVIOUS_IDENTITY_CHANGED');
  }
  for (const affected of plan.affectedProjects) assertWorkspaceIdentity(after.projects.find(p => p.id === affected.projectId)!);
}
export function validateRebind(material: RebindMaterial): void {
  if (isToolRepin(material)) { validateToolRepin(material); return; }
  const { plan, before, after, files } = material;
  if (plan.operation !== 'rebind' || !plan.rebind || plan.renewal || plan.retirement || plan.acceptForward) throw new Error('REBIND_PLAN_REQUIRED');
  const expected = structuredClone(before); expected.revision++;
  const affected = new Set(plan.affectedProjects.map(p => p.projectId));
  if (affected.size !== plan.affectedProjects.length || !affected.has(plan.projectId)) throw new Error('REBIND_CONSUMER_CLOSURE_CHANGED');
  const changedProviders = after.providers.filter(p => objectDigest(p) !== objectDigest(before.providers.find(old => old.id === p.id)));
  for (const provider of changedProviders) {
    const old = expected.providers.find(p => p.id === provider.id);
    if (provider.kind !== 'file' || old?.kind !== 'file') throw new Error('REBIND_PROVIDER_KIND_REFUSED');
    assertCredentialKeySeparation(after, provider);
    old.path = provider.path;
    if (objectDigest(old) !== objectDigest(provider)) throw new Error('REBIND_PROVIDER_MUTATION_REFUSED');
    for (const row of before.projects) if (Object.values(row.routine).some(b => b?.providerRef === provider.id) && !affected.has(row.id)) throw new Error('REBIND_PROVIDER_CONSUMER_MISSING');
  }
  const configs = files.filter(file => !file.path.startsWith(accountPaths().security + '/'));
  const permitted = new Set(after.projects.filter(p => affected.has(p.id)).flatMap(p => configPaths(p.workspace.path)));
  for (const file of configs) {
    if (!permitted.has(file.path) || !file.before || !file.after) throw new Error('REBIND_CONFIG_TARGET_REFUSED');
    const next = JSON.parse(file.after.toString()) as { effects?: { keyProvider?: { type?: string; ref?: string } } };
    const selector = next.effects?.keyProvider;
    if (selector?.type !== 'registered' || !selector.ref || !file.after.equals(selectorCandidate(file.before, selector.ref))) throw new Error('REBIND_CONFIG_DIFF_REFUSED');
    if (objectDigest(configWithoutSelector(file.before)) !== objectDigest(configWithoutSelector(file.after))) throw new Error('REBIND_MIXED_CONFIG_REFUSED');
  }
  for (const row of before.projects) {
    const next = after.projects.find(p => p.id === row.id);
    if (!next) throw new Error('REBIND_PROJECT_REMOVAL_REFUSED');
    const touches = configPaths(next.workspace.path).some(path => configs.some(file => file.path === path))
      || row.ceilingPreimages.some(source => configs.some(file => file.path === source.sourcePath));
    if (touches && !affected.has(row.id)) throw new Error('REBIND_CONFIG_CONSUMER_MISSING');
    if (!affected.has(row.id)) continue;
    const target = expected.projects.find(p => p.id === row.id)!;
    if (row.id === plan.projectId) { target.workspace = next.workspace; target.gitDir = next.gitDir; target.artifactRoot = next.artifactRoot; }
    if (objectDigest(Object.keys(row.routine).sort()) !== objectDigest(Object.keys(next.routine).sort())) throw new Error('REBIND_SUBSYSTEM_MUTATION_REFUSED');
    const changesSelector = configPaths(next.workspace.path).some(path => configs.some(file => file.path === path));
    if (!changesSelector && objectDigest(row.routine) !== objectDigest(next.routine)) throw new Error('REBIND_UNRELATED_SELECTOR_CHANGED');
    for (const [subsystem, binding] of Object.entries(changesSelector ? next.routine : {})) {
      const source = after.providers.find(p => p.id === binding!.providerRef)!;
      const oldSource = before.providers.find(p => p.id === row.routine[subsystem as keyof typeof row.routine]!.providerRef)!;
      if (!source || oldSource.publicSpkiDer !== source.publicSpkiDer || objectDigest(binding) !== objectDigest({ providerRef: source.id })) throw new Error('REBIND_KEY_MUTATION_REFUSED');
      for (const path of configPaths(next.workspace.path)) {
        const bytes = files.find(file => file.path === path)?.after ?? optionalPublic(path)!;
        const config = JSON.parse(bytes.toString()) as { effects?: { keyProvider?: { type?: string; ref?: string } } };
        if (config.effects?.keyProvider?.type !== 'registered' || config.effects.keyProvider.ref !== source.id) throw new Error('REBIND_SELECTOR_CLOSURE_CHANGED');
      }
    }
    target.routine = next.routine;
    const generated = [...configs]; refreshRebindPolicies(row, target, generated);
    for (const file of generated) {
      const captured = files.find(f => f.path === file.path);
      if (!captured || objectDigest(captured.after) !== objectDigest(file.after)) throw new Error('REBIND_SNAPSHOT_CHANGED');
    }
    const consumer = plan.affectedProjects.find(p => p.projectId === row.id)!;
    if (consumer.beforeRecordDigest !== objectDigest(row) || consumer.afterRecordDigest !== objectDigest(next)
      || objectDigest(consumer.categories) !== objectDigest(['admin.effect-keys.write', ...(row.ceilingPreimages.length ? ['admin.policy.write'] : [])])
      || objectDigest(consumer.resources) !== objectDigest(['host:effect-key-registry', ...row.ceilingPreimages.map(s => 'host:effect-policy:' + s.sourceId)].sort())) throw new Error('REBIND_AUTHORIZATION_SCOPE_CHANGED');
  }
  if (objectDigest(expected) !== objectDigest(after) || digest(canonicalBytes(after)) !== plan.registryAfter
    || digest(canonicalBytes(before)) !== plan.registryBefore) throw new Error('REBIND_MIXED_REGISTRY_REFUSED');
  const snapshots = new Set(after.projects.filter(p => affected.has(p.id)).flatMap(p => p.ceilingPreimages.map(s => join(accountPaths().security, 'policies', s.digest.slice(7) + '.json'))));
  for (const file of files) if (!configs.includes(file) && (!snapshots.has(file.path) || !file.after || digest(file.after).slice(7) + '.json' !== file.path.split('/').at(-1))) throw new Error('REBIND_EXTRA_PUBLICATION_REFUSED');
}
export async function recheckRebind(prepared: PreparedOperation, recovering = false): Promise<void> {
  const material = { plan: prepared.plan, before: prepared.view!.registry, after: prepared.registry, files: prepared.files };
  validateRebind(material); recheckRebindIdentities(material);
  for (const input of prepared.plan.inputPreimages) {
    const bytes = optionalPublic(input.path), actual = bytes ? digest(bytes) : null;
    const publication = prepared.plan.publications.find(file => file.path === input.path);
    if (actual !== input.digest && (!recovering || !publication || actual !== publication.afterDigest)) throw new Error('REBIND_INPUT_CHANGED: ' + input.path);
  }
  for (const affected of prepared.plan.affectedProjects) {
    const old = prepared.view!.registry.projects.find(p => p.id === affected.projectId)!, next = prepared.registry.projects.find(p => p.id === affected.projectId)!;
    for (const binding of Object.values(next.routine)) assertCredentialKeySeparation(prepared.registry, prepared.registry.providers.find(p => p.id === binding!.providerRef)!);
    assertArchiveIntact(next);
    const layers = await policyLayers(next.workspace.path), accepted = oldRebindLayers(old, next);
    if (old.adminPolicy === 'grant-required' && objectDigest(layers) !== objectDigest(accepted)) throw new Error('REBIND_POLICY_TOPOLOGY_CHANGED');
    if (old.adminPolicy === 'terminal-or-grant' && layers.some(l => l.policy?.tiers?.administrative || l.policy?.tiers?.['break-glass'])) throw new Error('REBIND_POLICY_TOPOLOGY_CHANGED');
    if (!old.acceptedRoot) continue;
    const trust = acceptedSnapshots(old);
    for (const [name, bytes] of [['artifact-trust-root.json', trust.rootBytes], ['artifact-trust-state.json', trust.stateBytes]] as const) {
      if (!optionalPublic(join(next.workspace.path, '.aiwg/security', name))?.equals(bytes)) throw new Error('REBIND_ACCEPTED_PAIR_CHANGED');
    }
    if ((await administrativeReadiness(next.workspace.path, trust.root, next, prepared.registry, layers)).some(path => !path.usable)) throw new Error('REBIND_ADMINISTRATIVE_PATH_UNUSABLE');
  }
}
