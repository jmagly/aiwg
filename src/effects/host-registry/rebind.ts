// Ordinary rebind freezes shared config consumers and both old and proposed identities.
import { prepareToolRepin } from './native-tool-repin.js';
import { join } from 'node:path';
import { effectSession } from '../host.js';
import { readJevRegistry } from './store.mjs';
import { absolute, onlyFlags, required, type RegistryArgs } from './arguments.js';
import { configPaths, refreshRebindPolicies, selectorCandidate } from './rebind-config.js';
import { workspaceIdentity, observedDirectory } from './workspace-identity.mjs';
import { newPlan, objectDigest, sealOperation, type PreparedOperation, type MutationFile } from './operation.js';
import { optionalPublic, publicRing } from './inventory.js';
import { digest } from './files.mjs';
import { validateRebind, recheckRebind } from './rebind-validation.js';
import { verifyRoutineSource } from './enrollment.js';
import { isExportedSource } from '../key-sources.js';
import { assertSourceQualification } from './source-qualification.js';
import { assertCredentialKeySeparation } from './credential-key-separation.js';
export async function prepareRebind(args: RegistryArgs): Promise<PreparedOperation> {
  if (args.flags.has('repin-tool')) return prepareToolRepin(args);
  onlyFlags(args, ['workspace', 'project-id', 'expected-record-digest', 'expected-registry-digest', 'routine-ref', 'key-path', 'interactive', 'grant', 'authorize']);
  if (args.delegations.length || args.groups.some(group => group.flags.size)) throw new Error('REBIND_GROUP_FIELDS_REFUSED');
  const workspace = absolute(args, 'workspace'), view = await readJevRegistry();
  if (!view || view.digest !== required(args, 'expected-registry-digest')) throw new Error('REGISTRY_CAS_CONFLICT');
  const old = view.registry.projects.find(p => p.id === required(args, 'project-id'));
  if (!old || objectDigest(old) !== required(args, 'expected-record-digest')) throw new Error('REBIND_RECORD_CAS_CONFLICT');
  if (!args.groups.length || args.groups.some(group => !old.routine[group.subsystem])) throw new Error('REBIND_REQUIRES_ENROLLED_SUBSYSTEM');
  const registry = structuredClone(view.registry); registry.revision++;
  const project = registry.projects.find(p => p.id === old.id)!;
  Object.assign(project, workspaceIdentity(workspace));
  const provider = registry.providers.find(p => p.id === required(args, 'routine-ref'));
  if (!provider || provider.kind !== 'file' && !isExportedSource(provider)) throw new Error('REBIND_REGISTERED_SOURCE_REQUIRED');
  if (args.flags.has('key-path')) {
    if (provider.kind !== 'file') throw new Error('SOURCE_READ_ONLY');
    provider.path = absolute(args, 'key-path');
    assertCredentialKeySeparation(registry, provider);
  }
  if (isExportedSource(provider)) assertSourceQualification(provider, registry);
  for (const group of args.groups) {
    const previous = view.registry.providers.find(p => p.id === old.routine[group.subsystem]!.providerRef)!;
    if (previous.publicSpkiDer !== provider.publicSpkiDer) throw new Error('ROTATION_REQUIRED: rebind cannot change a ledger key');
  }
  const changedPaths = new Set(configPaths(workspace));
  if (!changedPaths.size) throw new Error('REBIND_CONFIG_SOURCE_REQUIRED');
  const affected = new Set([old.id]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const row of registry.projects) {
      const usesConfig = configPaths(row.workspace.path).some(path => changedPaths.has(path));
      const usesProvider = args.flags.has('key-path') && Object.values(row.routine).some(b => b?.providerRef === provider.id);
      const capturesConfig = row.ceilingPreimages.some(source => changedPaths.has(source.sourcePath));
      if (!usesConfig && !usesProvider && !capturesConfig && !affected.has(row.id)) continue;
      if (!affected.has(row.id)) { affected.add(row.id); expanded = true; }
      if (usesConfig || usesProvider || row.id === old.id) {
        for (const path of configPaths(row.workspace.path)) if (!changedPaths.has(path)) { changedPaths.add(path); expanded = true; }
        for (const [subsystem, binding] of Object.entries(row.routine)) {
          const previous = registry.providers.find(p => p.id === binding!.providerRef)!;
          if (previous.publicSpkiDer !== provider.publicSpkiDer) throw new Error('REBIND_SHARED_SELECTOR_KEY_CONFLICT');
          row.routine[subsystem as keyof typeof row.routine] = { providerRef: provider.id };
        }
      }
    }
  }
  const files: MutationFile[] = [...changedPaths].sort().map(path => {
    const before = optionalPublic(path)!; return { path, before, after: selectorCandidate(before, provider.id) };
  });
  for (const id of affected) refreshRebindPolicies(view.registry.projects.find(p => p.id === id)!, registry.projects.find(p => p.id === id)!, files);
  const plan = newPlan('rebind', project, view, registry, '');
  plan.rebind = { previousIdentities: [...new Map([...affected].flatMap(id => {
    const row = view.registry.projects.find(p => p.id === id)!;
    return [row.workspace, row.gitDir, row.artifactRoot].flatMap(value => value ? [[value.path, { path: value.path, identity: observedDirectory(value.path) }] as const] : []);
  })).values()] };
  plan.affectedProjects = [...affected].sort().map(id => {
    const before = view.registry.projects.find(p => p.id === id)!, after = registry.projects.find(p => p.id === id)!;
    return { projectId: id, beforeRecordDigest: objectDigest(before), afterRecordDigest: objectDigest(after),
      categories: ['admin.effect-keys.write', ...(before.ceilingPreimages.length ? ['admin.policy.write'] : [])],
      resources: ['host:effect-key-registry', ...before.ceilingPreimages.map(source => 'host:effect-policy:' + source.sourceId)].sort() };
  });
  plan.categories = [...new Set(plan.affectedProjects.flatMap(p => p.categories))].sort();
  plan.resources = [...new Set(plan.affectedProjects.flatMap(p => p.resources))].sort();
  plan.policyPreimages = [...new Map([...affected].flatMap(id => view.registry.projects.find(p => p.id === id)!.ceilingPreimages).map(s => [objectDigest(s), s])).values()];
  for (const id of affected) {
    const row = registry.projects.find(p => p.id === id)!;
    for (const path of [join(row.workspace.path, '.git'), join(row.workspace.path, '.aiwg-location'), ...configPaths(row.workspace.path),
      join(row.workspace.path, '.aiwg/security/artifact-trust-root.json'), join(row.workspace.path, '.aiwg/security/artifact-trust-state.json')]) {
      if (path.endsWith('/.git') && row.gitDir?.path === path) continue;
      if (plan.inputPreimages.some(p => p.path === path)) continue;
      const bytes = optionalPublic(path); plan.inputPreimages.push({ path, digest: bytes ? digest(bytes) : null });
    }
    for (const subsystem of Object.keys(row.routine) as Array<keyof typeof row.routine>) {
      const session = await effectSession(row.workspace.path, subsystem), ring = publicRing(session);
      const binding = row.routine[subsystem]!, source = registry.providers.find(p => p.id === binding.providerRef)!;
      if (ring && ring.key.publicKey !== source.publicSpkiDer) throw new Error('ROTATION_REQUIRED');
      const path = join(row.artifactRoot.path, 'effects', subsystem, 'keyring.json'), bytes = optionalPublic(path);
      plan.inputPreimages.push({ path, digest: bytes ? digest(bytes) : null });
    }
  }
  const prepared: PreparedOperation = { registry, view, plan, project, files, recheck: async () => recheckRebind(prepared),
    beforeCommit: async () => verifyRebindSources(prepared) };
  sealOperation(prepared); validateRebind({ plan, before: view.registry, after: registry, files }); await prepared.recheck(); return prepared;
}
export async function verifyRebindSources(prepared: PreparedOperation): Promise<void> {
  const seen = new Set<string>();
  for (const affected of prepared.plan.affectedProjects) {
    const row = prepared.registry.projects.find(p => p.id === affected.projectId)!;
    for (const subsystem of Object.keys(row.routine) as Array<keyof typeof row.routine>) {
      const provider = prepared.registry.providers.find(p => p.id === row.routine[subsystem]!.providerRef)!;
      if (seen.has(provider.id)) continue; seen.add(provider.id);
      await verifyRoutineSource(provider, await effectSession(row.workspace.path, subsystem));
    }
  }
}
