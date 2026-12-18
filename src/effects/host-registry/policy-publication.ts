import { parsePublicTrustState } from './trust-state.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
// A shared config publication retains every live consumer and proves its post-commit maintenance paths.
import { join } from 'node:path';
import type { AiwgConfig } from '../../config/aiwg-config.js';
import { getConfigPath } from '../../config/control-config-path.js';
import { projectControlPath } from '../../config/project-artifacts.js';
import { loadHitlLayers } from '../../policy/hitl-config.js';
import { sha256 } from '../../security/artifact-trust.js';
import { parsePublicJson } from '../../security/trust-public-io.js';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { optionalPublic } from './inventory.js';
import { acceptedPolicyLayers, administrativeReadiness } from './administrative.js';
import { objectDigest, type PreparedOperation } from './operation.js';
export async function recheckPolicyPublication(prepared: PreparedOperation, readinessAt = new Date().toISOString()): Promise<void> {
  const { view, registry, plan, files } = prepared;
  if (!view || !['policy-write', 'policy-renew'].includes(plan.operation) || (plan.operation === 'policy-write' && plan.renewal !== null)) throw new Error('INVALID_SHARED_POLICY_OPERATION');
  const changedPaths = new Set(files.filter(file => view.registry.projects.some(project => project.ceilingPreimages.some(source => source.sourcePath === file.path))).map(file => file.path));
  const consumers = view.registry.projects.filter(project => project.ceilingPreimages.some(source => changedPaths.has(source.sourcePath)));
  if (!consumers.length || objectDigest(consumers.map(p => p.id).sort()) !== objectDigest(plan.affectedProjects.map(p => p.projectId).sort())) throw new Error('POLICY_CONSUMER_CLOSURE_CHANGED');
  for (const consumer of consumers) {
    const old = await acceptedPolicyLayers(consumer);
    if (!consumer.acceptedRoot) throw new Error('POLICY_OLD_AUTHORITY_MISSING');
    const rootPath = projectControlPath(consumer.workspace.path, 'security/artifact-trust-root.json');
    const statePath = projectControlPath(consumer.workspace.path, 'security/artifact-trust-state.json');
    const rootBytes = optionalPublic(rootPath), stateBytes = optionalPublic(statePath);
    if (!rootBytes || !stateBytes || sha256(rootBytes) !== consumer.acceptedRoot.rootSha256
      || consumer.acceptedStateDigest && digest(stateBytes) !== consumer.acceptedStateDigest) throw new Error('HOST_ROOT_MISMATCH');
    const root = bootstrapCurrentTrustRoot(rootBytes, consumer.acceptedRoot.rootSha256, 'accepted').root;
    const state = parsePublicTrustState(stateBytes);
    if (state.rootVersion !== consumer.acceptedRoot.version || state.rootSha256 !== consumer.acceptedRoot.rootSha256 || Date.parse(state.trustedTime) > Date.now()) throw new Error('HOST_ROOT_MISMATCH');
    const layers = (await loadHitlLayers(consumer.workspace.path, { readConfig: async directory => {
      const path = getConfigPath(directory), bytes = files.find(file => file.path === path)?.after ?? optionalPublic(path);
      return bytes ? parsePublicJson(bytes) as AiwgConfig : null;
    } })).layers;
    if (objectDigest(old.map(layer => layer.source)) !== objectDigest(layers.map(layer => layer.source))) throw new Error('POLICY_SOURCE_TOPOLOGY_CHANGED');
    const next = registry.projects.find(project => project.id === consumer.id);
    if (!next || next.adminPolicy !== consumer.adminPolicy) throw new Error('POLICY_LATCH_CHANGED');
    for (const source of next.ceilingPreimages) {
      const candidate = files.find(file => file.path === source.sourcePath)?.after;
      if (candidate && digest(candidate) !== source.digest) throw new Error('POLICY_REFRESH_DIGEST_MISMATCH');
      const snapshot = files.find(file => file.path === join(accountPaths().security, 'policies', `${source.digest.slice(7)}.json`))?.after
        ?? checkedFile(join(accountPaths().security, 'policies', `${source.digest.slice(7)}.json`), accountPaths().account.uid);
      if (digest(snapshot) !== source.digest) throw new Error('POLICY_REFRESH_SNAPSHOT_INVALID');
    }
    if ((await administrativeReadiness(consumer.workspace.path, root, next, registry, layers, readinessAt)).some(path => !path.usable)) throw new Error('POLICY_LAST_MAINTENANCE_PATH_REFUSED');
  }
}
