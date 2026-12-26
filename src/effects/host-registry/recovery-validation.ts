import { isPolicyRecapture, recheckPolicyRecapture } from './policy-recapture.js';
import { recheckTrustRepin } from '../../security/trust-repin.js';
import { recheckRetirementAuthority } from './retirement-authority.js';
import { recheckRebind } from './rebind-validation.js';
import { recheckRegisteredRecord } from './registration-routing.js';
import { recheckStrictEnrollment } from './strict-enrollment.js';
import { acceptedSnapshots } from './trust-maintenance.js';
import { assertCredentialKeySeparation } from './credential-key-separation.js';
import { validateRenewal } from './renewal-validation.js';
// Precommit recovery repeats frozen identities, input preimages and candidate maintenance checks without credential access.
import { join, dirname } from 'node:path';
import { projectControlPath, projectAiwgPath } from '../../config/project-artifacts.js';
import type { AiwgConfig } from '../../config/aiwg-config.js';
import { getConfigPath } from '../../config/control-config-path.js';
import { loadHitlLayers } from '../../policy/hitl-config.js';
import { verifyRootTransition } from '../../security/artifact-trust.js';
import { parsePublicJson } from '../../security/trust-public-io.js';
import { inspectionProgress, validateNextBody } from '../../security/trust-authoring.js';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { optionalPublic } from './inventory.js';
import { directoryIdentity, sameDirectoryIdentity } from './identity.mjs';
import { bootstrapCurrentTrustRoot } from './current-root.js';
import { parsePublicTrustState } from './trust-state.js';
import { administrativeReadiness } from './administrative.js';
import { assertReplacementHistory } from './history.js';
import { observeRetirement } from './retirement.js';
import { rootQuorumRevocation } from './root-quorum.js';
import { objectDigest, type PreparedOperation } from './operation.js';
import type { HostJournal, HostRegistry } from './schema-types.js';
export async function recheckRecoveryCandidates(journal: HostJournal, before: HostRegistry | null, registry: HostRegistry): Promise<void> {
  if (journal.operation === 'adopt') for (const provider of registry.providers.filter(p => !before?.providers.some(old => old.id === p.id))) assertCredentialKeySeparation(registry, provider);
  if (journal.operation === 'retire') {
    if (!before) throw new Error('RETIREMENT_OLD_REGISTRY_MISSING');
    await recheckRetirementAuthority(journal.plan, before);
  }
  const paths = accountPaths();
  const files = journal.files.map(file => ({ path: file.path,
    before: file.beforeCopy ? checkedFile(file.beforeCopy, paths.account.uid, 32 * 1024 * 1024) : null,
    after: file.afterCopy ? checkedFile(file.afterCopy, paths.account.uid, 32 * 1024 * 1024) : null }));
  if (journal.operation === 'register') {
    if (!before) throw new Error('REGISTRATION_OLD_REGISTRY_REQUIRED');
    await recheckRegisteredRecord({ plan: journal.plan, registry, files, project: registry.projects.find(p => p.id === journal.projectId)!,
      view: { registry: before, bytes: Buffer.alloc(0), digest: journal.registryBefore! } } as PreparedOperation, true);
  }
  if (journal.plan.strictActivation) {
    if (!before) throw new Error('STRICT_ENROLLMENT_OLD_REGISTRY_REQUIRED');
    await recheckStrictEnrollment({ plan: journal.plan, registry, files, project: registry.projects.find(p => p.id === journal.projectId)!,
      view: { registry: before, bytes: Buffer.alloc(0), digest: journal.registryBefore! } } as PreparedOperation, true);
  }
  if (journal.operation === 'repin') {
    if (!before || journal.authorization.method !== 'terminal') throw new Error('REPIN_TERMINAL_AUTHORIZATION_REQUIRED');
    await recheckTrustRepin({ plan: journal.plan, registry, files, project: registry.projects.find(p => p.id === journal.projectId)!,
      view: { registry: before, digest: journal.registryBefore!, bytes: Buffer.alloc(0) } } as PreparedOperation);
  }
  if (before && isPolicyRecapture({ plan: journal.plan, before, after: registry, files })) await recheckPolicyRecapture({ plan: journal.plan, view: { registry: before }, registry, files } as PreparedOperation);
  if (journal.operation === 'rebind') {
    if (!before) throw new Error('REBIND_OLD_REGISTRY_REQUIRED');
    await recheckRebind({ plan: journal.plan, registry, files, project: registry.projects.find(p => p.id === journal.projectId)!, view: { registry: before, bytes: Buffer.alloc(0), digest: journal.registryBefore! } } as PreparedOperation, true); return;
  }
  if (journal.operation === 'policy-renew') {
    if (!before) throw new Error('RENEWAL_OLD_REGISTRY_MISSING');
    validateRenewal({ plan: journal.plan, before, after: registry, files }, new Date().toISOString(), false);
  }
  const candidateBytes = (path: string): Buffer | null => {
    const mutation = files.find(file => file.path === path); return mutation ? mutation.after : optionalPublic(path);
  };
  for (const input of journal.plan.inputPreimages) {
    const bytes = optionalPublic(input.path), actual = bytes ? digest(bytes) : null;
    const mutation = journal.files.find(file => file.path === input.path);
    if (actual !== input.digest && (!mutation || actual !== mutation.afterDigest)) throw new Error(`RECOVERY_INPUT_CHANGED: ${input.path}`);
  }
  for (const affected of journal.plan.affectedProjects) {
    const old = before?.projects.find(project => project.id === affected.projectId);
    if (journal.operation === 'retire' && affected.projectId === journal.projectId) {
      if (!old || !journal.plan.retirement || observeRetirement(old) !== journal.plan.retirement.reason) throw new Error('RETIREMENT_DEATH_CHANGED');
      continue;
    }
    const project = registry.projects.find(project => project.id === affected.projectId) ?? old;
    if (!project) throw new Error('RECOVERY_PROJECT_MISSING');
    if (!sameDirectoryIdentity(project.workspace, directoryIdentity(project.workspace.path)) || !sameDirectoryIdentity(project.artifactRoot, directoryIdentity(project.artifactRoot.path))
      || project.gitDir && !sameDirectoryIdentity(project.gitDir, directoryIdentity(project.gitDir.path))) throw new Error('RECOVERY_PROJECT_IDENTITY_CHANGED');
    const layers = (await loadHitlLayers(project.workspace.path, { readConfig: async root => {
      const bytes = candidateBytes(getConfigPath(root)); return bytes ? parsePublicJson(bytes) as AiwgConfig : null;
    } })).layers;
    const expected = new Set<string>();
    for (const layer of layers) {
      expected.add(layer.source); const copy = projectAiwgPath(dirname(dirname(layer.source)), 'aiwg.config');
      if (copy !== layer.source && candidateBytes(copy)) expected.add(copy);
    }
    if (project.adminPolicy === 'grant-required' && (expected.size !== project.ceilingPreimages.length || project.ceilingPreimages.some(source => !expected.has(source.sourcePath)))) throw new Error('RECOVERY_POLICY_TOPOLOGY_CHANGED');
    if (project.adminPolicy === 'terminal-or-grant' && layers.some(layer => layer.policy?.tiers?.administrative || layer.policy?.tiers?.['break-glass'])) throw new Error('RECOVERY_POLICY_TOPOLOGY_CHANGED');
    for (const source of project.ceilingPreimages) {
      const bytes = candidateBytes(source.sourcePath), snapshot = candidateBytes(join(paths.security, 'policies', `${source.digest.slice(7)}.json`));
      if (!bytes || !snapshot || digest(bytes) !== source.digest || digest(snapshot) !== source.digest) throw new Error('RECOVERY_POLICY_PREIMAGE_CHANGED');
    }
    if (!project.acceptedRoot) continue;
    const rootPath = projectControlPath(project.workspace.path, 'security/artifact-trust-root.json'), statePath = projectControlPath(project.workspace.path, 'security/artifact-trust-state.json');
    const rootBytes = candidateBytes(rootPath), stateBytes = candidateBytes(statePath);
    if (!rootBytes || !stateBytes) throw new Error('RECOVERY_LIVE_PAIR_MISSING');
    const root = bootstrapCurrentTrustRoot(rootBytes, project.acceptedRoot.rootSha256, old?.acceptedRoot?.rootSha256 === project.acceptedRoot.rootSha256 ? 'accepted' : 'candidate').root, state = parsePublicTrustState(stateBytes);
    if (root.signed.version !== project.acceptedRoot.version || state.rootSha256 !== project.acceptedRoot.rootSha256 || state.rootVersion !== project.acceptedRoot.version
      || Date.parse(state.trustedTime) > Date.now() || project.acceptedStateDigest && digest(stateBytes) !== project.acceptedStateDigest) throw new Error('RECOVERY_LIVE_PAIR_MISMATCH');
    const prepared = { registry, project, plan: journal.plan, files, view: before ? { registry: before, digest: journal.registryBefore!, bytes: Buffer.alloc(0) } : null } as PreparedOperation;
    if (old?.acceptedRoot && journal.operation === 'update') {
      const anchor = journal.plan.acceptForward ? acceptedSnapshots(old) : null;
      const oldRoot = anchor?.rootBytes ?? files.find(file => file.path === rootPath)?.before, oldState = anchor?.stateBytes ?? files.find(file => file.path === statePath)?.before;
      if (!oldRoot || !oldState) throw new Error('RECOVERY_OLD_PAIR_MISSING');
      const previous = bootstrapCurrentTrustRoot(oldRoot, old.acceptedRoot.rootSha256, 'accepted').root;
      validateNextBody(previous, root.signed); verifyRootTransition(oldRoot, rootBytes, parsePublicTrustState(oldState));
      if (inspectionProgress(root, previous).missingPossession.length) throw new Error('ROOT_MEMBER_POSSESSION_REQUIRED');
    } else if (journal.operation === 'install' && root.signed.root.keyIds.some(id => !inspectionProgress(root).newQuorum?.validIdentityIds.includes(id))) throw new Error('ROOT_MEMBER_POSSESSION_REQUIRED');
    assertReplacementHistory(project, root);
    if (!rootQuorumRevocation(prepared) && (await administrativeReadiness(project.workspace.path, root, project, registry, layers)).some(path => !path.usable)) throw new Error('RECOVERY_ADMINISTRATIVE_PATH_UNUSABLE');
    if (old && objectDigest(old.workspace) !== objectDigest(project.workspace)) throw new Error('RECOVERY_PROJECT_IDENTITY_CHANGED');
  }
}
