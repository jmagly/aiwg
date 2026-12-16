// Explicit re-pin changes only one OS helper after every enrolled consumer approves the frozen plan.
import { digest } from './files.mjs';
import { canonicalBytes } from './json.mjs';
import { nativeTool } from './native-tool.js';
import { readJevRegistry } from './store.mjs';
import { absolute, onlyFlags, type RegistryArgs } from './arguments.js';
import { newPlan, objectDigest, sealOperation, type PreparedOperation } from './operation.js';
import { observedDirectory } from './workspace-identity.mjs';
import { refuseDeadConsumers } from './dead-consumers.js';
import type { RebindMaterial } from './rebind-validation.js';
export function isToolRepin(material: RebindMaterial): boolean {
  return material.plan.operation === 'rebind' && objectDigest(material.before.tools) !== objectDigest(material.after.tools);
}
export function validateToolRepin(material: RebindMaterial): void {
  const { plan, before, after, files } = material;
  if (plan.operation !== 'rebind' || !plan.rebind || files.length || plan.renewal || plan.retirement || plan.acceptForward) throw new Error('REPIN_MIXED_OPERATION_REFUSED');
  const tool = nativeTool(), previous = before.tools.find(t => t.id === tool.id);
  if (!previous || objectDigest(previous) === objectDigest(tool)) throw new Error('REPIN_TOOL_CHANGE_REQUIRED');
  const expected = structuredClone(before); expected.revision++;
  expected.tools[expected.tools.findIndex(t => t.id === tool.id)] = tool;
  if (plan.registryBefore !== digest(canonicalBytes(before)) || plan.registryAfter !== digest(canonicalBytes(after)) || objectDigest(expected) !== objectDigest(after)) throw new Error('REPIN_MIXED_REGISTRY_REFUSED');
  const refs = new Set(before.providers.filter(p => 'toolRef' in p && p.toolRef === tool.id).map(p => p.id));
  const consumers = before.projects.filter(p => Object.values(p.routine).some(b => refs.has(b!.providerRef)) || p.approvals.some(a => refs.has(a.providerRef)));
  if (!consumers.some(p => p.id === plan.projectId) || objectDigest(consumers.map(p => p.id).sort()) !== objectDigest(plan.affectedProjects.map(a => a.projectId).sort())
    || plan.categories.join() !== 'admin.effect-keys.write' || plan.resources.join() !== 'host:effect-key-registry') throw new Error('REPIN_CONSUMER_CLOSURE_CHANGED');
  for (const p of consumers) {
    const a = plan.affectedProjects.find(a => a.projectId === p.id)!;
    if (a.beforeRecordDigest !== objectDigest(p) || a.afterRecordDigest !== objectDigest(p) || a.categories.join() !== 'admin.effect-keys.write' || a.resources.join() !== 'host:effect-key-registry') throw new Error('REPIN_SCOPE_CHANGED');
  }
}
export async function prepareToolRepin(args: RegistryArgs): Promise<PreparedOperation> {
  onlyFlags(args, ['workspace', 'repin-tool', 'interactive', 'grant', 'authorize']);
  if (args.groups.length || args.delegations.length) throw new Error('REPIN_GROUPS_REFUSED');
  const view = await readJevRegistry(), workspace = absolute(args, 'workspace');
  if (!view) throw new Error('HOST_PROJECT_NOT_ENROLLED');
  const project = view.registry.projects.find(p => p.workspace.path === workspace), tool = nativeTool();
  if (!project) throw new Error('HOST_PROJECT_NOT_ENROLLED');
  const registry = structuredClone(view.registry); registry.revision++;
  const index = registry.tools.findIndex(t => t.id === tool.id);
  if (index < 0) throw new Error('HOST_NATIVE_TOOL_NOT_ENROLLED');
  if (objectDigest(registry.tools[index]) === objectDigest(tool)) throw new Error('REPIN_TOOL_CHANGE_REQUIRED');
  registry.tools[index] = tool;
  const refs = new Set(registry.providers.filter(p => 'toolRef' in p && p.toolRef === tool.id).map(p => p.id));
  const consumers = registry.projects.filter(p => Object.values(p.routine).some(b => refs.has(b!.providerRef)) || p.approvals.some(a => refs.has(a.providerRef)));
  refuseDeadConsumers(consumers, view.digest, view.registry);
  const plan = newPlan('rebind', project, view, registry, '');
  plan.affectedProjects = consumers.map(p => ({ projectId: p.id, beforeRecordDigest: objectDigest(p), afterRecordDigest: objectDigest(p), categories: ['admin.effect-keys.write'], resources: ['host:effect-key-registry'] }));
  plan.rebind = { previousIdentities: [...new Map(consumers.flatMap(p => [p.workspace, p.gitDir, p.artifactRoot].flatMap(i => i ? [[i.path, { path: i.path, identity: observedDirectory(i.path) }] as const] : []))).values()] };
  const prepared: PreparedOperation = { project, view, registry, plan, files: [], recheck: async () => {
    const { recheckRebind } = await import('./rebind-validation.js'); await recheckRebind(prepared);
  } };
  sealOperation(prepared); await prepared.recheck(); return prepared;
}
