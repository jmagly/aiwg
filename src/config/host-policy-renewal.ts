import { requireRenewalClosure } from '../effects/host-registry/renewal-closure.js';
import { refuseDeadConsumers } from '../effects/host-registry/dead-consumers.js';
// The existing config owner prepares date-only shared publications from protected accepted snapshots.
import { dirname, join } from 'node:path';
import { getConfigPath, type AiwgConfig } from './aiwg-config.js';
import { projectAiwgPath } from './project-artifacts.js';
import { canonicalJson } from '../security/artifact-trust.js';
import { parsePublicJson } from '../security/trust-public-io.js';
import { acceptedPolicyLayers } from '../effects/host-registry/administrative.js';
import { accountPaths } from '../effects/host-registry/files.mjs';
import { readJevRegistry } from '../effects/host-registry/store.mjs';
import { optionalPublic, byteDigest } from '../effects/host-registry/inventory.js';
import { immutableSnapshot } from '../effects/host-registry/immutable-snapshot.js';
import { newPlan, objectDigest, sealOperation, type PreparedOperation, type MutationFile } from '../effects/host-registry/operation.js';
import { recheckPolicyPublication } from '../effects/host-registry/policy-publication.js';
import { validateRenewal } from '../effects/host-registry/renewal-validation.js';
import type { AdoptionRenewalSource } from './adoption-renewal.js';
import type { HostPolicyRenewal } from '../effects/host-registry/schema-types.js';
export async function preparePolicyRenewal(sources: AdoptionRenewalSource[]): Promise<PreparedOperation> {
  const view = await readJevRegistry(); if (!view) throw new Error('HOST_POLICY_NOT_ENROLLED');
  if (!sources.length) throw new Error('RENEWAL_SOURCE_REQUIRED');
  const registry = structuredClone(view.registry); registry.revision++;
  const paths = new Set<string>(), files: MutationFile[] = [];
  const renewal: HostPolicyRenewal = { preparedAt: new Date().toISOString(), sources: [] };
  for (const source of sources) {
    const path = getConfigPath(source.target), primary = optionalPublic(path);
    const accepted = view.registry.projects.flatMap(p => p.ceilingPreimages).filter(s => s.sourcePath === path);
    if (!primary || !accepted.length || accepted.some(s => s.digest !== source.expectedPolicyDigest) || byteDigest(primary) !== source.expectedPolicyDigest) throw new Error('RENEWAL_ACCEPTED_PREIMAGE_CHANGED');
    const policy = (parsePublicJson(primary) as AiwgConfig).authorization?.hitl;
    if (!policy) throw new Error('RENEWAL_POLICY_MISSING');
    const copy = projectAiwgPath(dirname(dirname(path)), 'aiwg.config');
    const copyPaths = copy !== path && optionalPublic(copy) ? [copy] : [];
    renewal.sources.push({ source: { sourceId: accepted[0].sourceId, sourcePath: path, beforeDigest: source.expectedPolicyDigest, copyPaths },
      beforeReviewedAt: policy.reviewedAt, beforeExpiresAt: policy.expiresAt, afterReviewedAt: source.reviewedAt, afterExpiresAt: source.expiresAt });
    for (const filePath of [path, ...copyPaths]) {
      if (paths.has(filePath)) throw new Error('RENEWAL_DUPLICATE_SOURCE'); paths.add(filePath);
      const before = optionalPublic(filePath); if (!before) throw new Error('RENEWAL_COPY_MISSING');
      const config = parsePublicJson(before) as AiwgConfig;
      if (canonicalJson(config.authorization?.hitl) !== canonicalJson(policy)) throw new Error('RENEWAL_COPY_POLICY_DIFFERS');
      const next = structuredClone(config); next.authorization!.hitl!.reviewedAt = source.reviewedAt; next.authorization!.hitl!.expiresAt = source.expiresAt;
      const after = Buffer.from(canonicalJson(next) + '\n'); files.push({ path: filePath, before, after });
      const snapshotPath = join(accountPaths().security, 'policies', `${byteDigest(after).slice(7)}.json`);
      if (!files.some(file => file.path === snapshotPath)) files.push(immutableSnapshot(snapshotPath, after));
    }
  }
  const consumers = view.registry.projects.filter(p => p.ceilingPreimages.some(s => paths.has(s.sourcePath)));
  if (!consumers.length) throw new Error('RENEWAL_CONSUMER_REQUIRED');
  refuseDeadConsumers(consumers, view.digest, view.registry);
  await requireRenewalClosure(view.registry, sources);
  for (const consumer of consumers) {
    await acceptedPolicyLayers(consumer);
    for (const preimage of registry.projects.find(p => p.id === consumer.id)!.ceilingPreimages) {
      const write = files.find(file => file.path === preimage.sourcePath);
      if (write?.after) preimage.digest = byteDigest(write.after);
    }
  }
  const project = registry.projects.find(p => p.id === consumers[0].id)!;
  const plan = newPlan('policy-renew', project, view, registry, ''); plan.renewal = renewal;
  plan.categories = ['admin.policy.write'];
  plan.affectedProjects = consumers.map(p => ({ projectId: p.id, beforeRecordDigest: objectDigest(p), afterRecordDigest: objectDigest(registry.projects.find(n => n.id === p.id)),
    categories: plan.categories, resources: p.ceilingPreimages.filter(s => paths.has(s.sourcePath)).map(s => `host:effect-policy:${s.sourceId}`).sort() }));
  plan.resources = [...new Set(plan.affectedProjects.flatMap(p => p.resources))].sort();
  plan.policyPreimages = [...new Map(consumers.flatMap(p => p.ceilingPreimages).map(s => [objectDigest(s), s])).values()];
  const prepared: PreparedOperation = { plan, project, view, registry, files, recheck: async () => {
    validateRenewal({ plan, before: view.registry, after: registry, files }, new Date().toISOString());
    await recheckPolicyPublication(prepared);
  } };
  sealOperation(prepared);
  validateRenewal({ plan, before: view.registry, after: registry, files }, new Date().toISOString(), true, false);
  const readinessAt = new Date(Math.max(Date.now(), ...sources.map(source => Date.parse(source.reviewedAt)))).toISOString();
  await recheckPolicyPublication(prepared, readinessAt); return prepared;
}
