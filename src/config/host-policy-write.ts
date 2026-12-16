import { refuseDeadConsumers } from '../effects/host-registry/dead-consumers.js';
// The existing config owner publishes captured policy sources and refreshes every active consumer atomically.
import { join } from 'node:path';
import { getConfigPath, type AiwgConfig } from './aiwg-config.js';
import { projectAiwgPath } from './project-artifacts.js';
import { loadHitlLayers } from '../policy/hitl-config.js';
import type { HitlLayer } from '../policy/hitl-types.js';
import { parsePublicJson } from '../security/trust-public-io.js';
import { readHostGrantContext } from '../effects/host-registry/grant-policy.js';
import { acceptedPolicyLayers, administrativeReadiness } from '../effects/host-registry/administrative.js';
import { readJevRegistry } from '../effects/host-registry/store.mjs';
import { accountPaths } from '../effects/host-registry/files.mjs';
import { optionalPublic, byteDigest } from '../effects/host-registry/inventory.js';
import { newPlan, objectDigest, sealOperation, operationOutput, type PreparedOperation, type MutationFile } from '../effects/host-registry/operation.js';
import { authorizeOperation } from '../effects/host-registry/authorize.js';
import { parseRegistryArgs } from '../effects/host-registry/arguments.js';
import { immutableSnapshot } from '../effects/host-registry/immutable-snapshot.js';
import { recheckPolicyPublication } from '../effects/host-registry/policy-publication.js';
import { loadOperationProposal } from '../effects/host-registry/proposal.js';
import type { AdminPlanOptions } from '../policy/admin-plan.js';
import type { HostOutput } from '../effects/host-registry/schema-types.js';
function selectedValue(config: AiwgConfig, key: string): unknown {
  let value: unknown = config;
  for (const part of key.split('.')) {
    if (!part || ['__proto__', 'constructor', 'prototype'].includes(part)) throw new Error('INVALID_CAPTURED_CONFIG_KEY');
    value = value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined;
  }
  return value;
}
function selectedCandidate(before: AiwgConfig, candidate: AiwgConfig, key: string): AiwgConfig {
  if (key === '*') {
    if (['rules', 'effects'].some(owner => objectDigest(selectedValue(before, owner) ?? null) !== objectDigest(selectedValue(candidate, owner) ?? null))) throw new Error('CAPTURED_CONFIG_MIXED_AUTHORIZATION_REQUIRED: use the existing rule or key owner');
    return structuredClone(candidate);
  }
  const result = structuredClone(before), value = selectedValue(candidate, key), parts = key.split('.');
  let parent = result as unknown as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) {
    if (!parent[part] || typeof parent[part] !== 'object' || Array.isArray(parent[part])) parent[part] = {};
    parent = parent[part] as Record<string, unknown>;
  }
  if (value === undefined) delete parent[parts.at(-1)!];
  else parent[parts.at(-1)!] = structuredClone(value);
  return result;
}
export async function writeCapturedPolicyConfig(target: string, candidate: AiwgConfig, options: AdminPlanOptions, key = 'authorization.hitl'): Promise<HostOutput | null> {
  const view = await readJevRegistry(); if (!view) return null;
  const primary = getConfigPath(target), copy = projectAiwgPath(target, 'aiwg.config');
  const paths = [...new Set([primary, ...(copy !== primary && optionalPublic(copy) ? [copy] : [])])];
  const consumers = view.registry.projects.filter(project => project.ceilingPreimages.some(source => paths.includes(source.sourcePath)));
  if (!consumers.length) return null;
  refuseDeadConsumers(consumers, view.digest, view.registry);
  if (/^(rules|effects)(\.|$)/.test(key)) throw new Error('CAPTURED_CONFIG_MIXED_AUTHORIZATION_REQUIRED: use the existing rule or key owner with an atomic policy-preimage refresh');
  if (options.digest) {
    const prepared = await loadOperationProposal(options.digest);
    if (prepared.plan.operation !== 'policy-write' || !prepared.files.some(file => file.path === primary
      && file.after && objectDigest(selectedValue(parsePublicJson(file.after) as AiwgConfig, key)) === objectDigest(selectedValue(candidate, key)))) throw new Error('CANDIDATE_DIFFERS_FROM_FROZEN_POLICY_PLAN');
    return options.dryRun ? operationOutput(prepared, true) : authorizeOperation(prepared, parseRegistryArgs(['--authorize', options.digest]));
  }
  if (options.grantId) throw new Error('EXACT_PROTECTED_POLICY_PLAN_REQUIRED: use --authorize with the stored dry-run digest after all consumers approve it');
  const registry = structuredClone(view.registry); registry.revision++;
  const beforeLayers = new Map<string, HitlLayer[]>(), files: MutationFile[] = [];
  for (const path of paths) {
    const bytes = optionalPublic(path); if (!bytes) throw new Error(`CAPTURED_POLICY_SOURCE_MISSING: ${path}`);
    const before = parsePublicJson(bytes) as AiwgConfig;
    const after = selectedCandidate(before, candidate, key);
    files.push({ path, before: bytes, after: Buffer.from(JSON.stringify(after, null, 2) + '\n') });
  }
  const afterLayers = async (workspace: string) => (await loadHitlLayers(workspace, { readConfig: async root => {
    const file = getConfigPath(root), bytes = files.find(write => write.path === file)?.after ?? optionalPublic(file);
    return bytes ? parsePublicJson(bytes) as AiwgConfig : null;
  } })).layers;
  for (const consumer of consumers) {
    const old = await acceptedPolicyLayers(consumer); beforeLayers.set(consumer.id, old);
    const current = readHostGrantContext(consumer.workspace.path, new Date().toISOString());
    if (current.digest !== view.digest) throw new Error('POLICY_REGISTRY_PREIMAGE_CHANGED');
    const layers = await afterLayers(consumer.workspace.path);
    if (objectDigest(layers.map(layer => layer.source)) !== objectDigest(old.map(layer => layer.source))) throw new Error('POLICY_SOURCE_TOPOLOGY_CHANGED');
    const next = registry.projects.find(project => project.id === consumer.id)!;
    for (const source of next.ceilingPreimages) {
      const write = files.find(file => file.path === source.sourcePath); if (!write?.after) continue;
      source.digest = byteDigest(write.after);
      const path = join(accountPaths().security, 'policies', `${source.digest.slice(7)}.json`);
      if (!files.some(file => file.path === path)) files.push(immutableSnapshot(path, write.after));
    }
    const maintenance = await administrativeReadiness(consumer.workspace.path, current.root, next, registry, layers);
    if (maintenance.some(path => !path.usable)) throw new Error(`POLICY_LAST_MAINTENANCE_PATH_REFUSED: ${JSON.stringify(maintenance)}`);
  }
  const project = registry.projects.find(project => project.id === consumers[0].id)!;
  const plan = newPlan('policy-write', project, view, registry, objectDigest(candidate));
  plan.categories = ['admin.policy.write'];
  plan.affectedProjects = consumers.map(consumer => ({ projectId: consumer.id, beforeRecordDigest: objectDigest(consumer),
    afterRecordDigest: objectDigest(registry.projects.find(project => project.id === consumer.id)), categories: plan.categories,
    resources: consumer.ceilingPreimages.filter(source => paths.includes(source.sourcePath)).map(source => `host:effect-policy:${source.sourceId}`).sort() }));
  plan.resources = [...new Set(plan.affectedProjects.flatMap(project => project.resources))].sort();
  plan.policyPreimages = [...new Map(consumers.flatMap(project => project.ceilingPreimages.filter(source => paths.includes(source.sourcePath))).map(source => [objectDigest(source), source])).values()];
  const prepared: PreparedOperation = { view, registry, project, plan, files, recheck: async () => {
    for (const consumer of consumers) {
      const current = await acceptedPolicyLayers(consumer);
      if (objectDigest(current) !== objectDigest(beforeLayers.get(consumer.id))) throw new Error('POLICY_SOURCE_PREIMAGE_CHANGED');
      const root = consumer.acceptedRoot;
      if (!root) throw new Error('POLICY_OLD_AUTHORITY_MISSING');
      const { bootstrapTrustRoot } = await import('../security/artifact-trust.js');
      const rootBytes = optionalPublic(join(accountPaths().security, 'roots', `${root.rootSha256}.json`));
      if (!rootBytes) throw new Error('POLICY_OLD_ROOT_SNAPSHOT_MISSING');
      const accepted = bootstrapTrustRoot(rootBytes, root.rootSha256).root;
      const next = registry.projects.find(project => project.id === consumer.id)!;
      const layers = await afterLayers(consumer.workspace.path);
      if ((await administrativeReadiness(consumer.workspace.path, accepted, next, registry, layers)).some(path => !path.usable)) throw new Error('POLICY_LAST_MAINTENANCE_PATH_REFUSED');
    }
  } };
  const original = prepared.recheck;
  prepared.recheck = async () => { await original(); await recheckPolicyPublication(prepared); };
  sealOperation(prepared);
  // Initial execution needs grants for the exact stored attempt, never a reconstructed candidate.
  if (!options.dryRun) throw new Error('POLICY_PREVIEW_REQUIRED: run this exact config change with --dry-run, obtain all consumer approvals, then use --authorize');
  return operationOutput(prepared, true);
}
