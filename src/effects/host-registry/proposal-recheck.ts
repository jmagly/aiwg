import { isPolicyRecapture, recheckPolicyRecapture } from './policy-recapture.js';
import { recheckTrustRepin } from '../../security/trust-repin.js';
import { recheckRetirementAuthority } from './retirement-authority.js';
import { acceptedSnapshots } from './trust-maintenance.js';
import { validateRenewal } from './renewal-validation.js';
import { parsePublicTrustState } from './trust-state.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
// Revalidate an exact protected preview against current time, identities and its old accepted authority.
import { join } from 'node:path';
import { accountPaths, checkedFile } from './files.mjs';
import { directoryIdentity, sameDirectoryIdentity } from './identity.mjs';
import { optionalPublic, byteDigest } from './inventory.js';
import { acceptedPolicyLayers, administrativeReadiness } from './administrative.js';
import { assertReplacementHistory } from './history.js';
import { objectDigest, type PreparedOperation } from './operation.js';
import { projectControlPath } from '../../config/project-artifacts.js';
import { verifyRootTransition, canonicalJson } from '../../security/artifact-trust.js';
import { inspectionProgress, validateNextBody } from '../../security/trust-authoring.js';
import { rootQuorumRevocation } from './root-quorum.js';
import { recheckRegisteredRecord } from './registration-routing.js';
import { recheckEnrollment } from './enrollment.js';
import { recheckPolicyPublication } from './policy-publication.js';
import { observeRetirement } from './retirement.js';
export async function recheckLoadedOperation(prepared: PreparedOperation): Promise<void> {
  const { plan, view, registry, project } = prepared;
  if (plan.operation === 'repin') await recheckTrustRepin(prepared);
  if (plan.operation === 'register') await recheckRegisteredRecord(prepared);
  const recapture = isPolicyRecapture({ plan, before: view!.registry, after: registry, files: prepared.files });
  if (recapture) await recheckPolicyRecapture(prepared);
  if (plan.operation === 'retire') await recheckRetirementAuthority(plan, view!.registry);
  if (Date.now() - Date.parse(plan.createdAt) > 900_000 || Date.parse(plan.createdAt) > Date.now()) throw new Error('PROPOSAL_EXPIRED');
  for (const input of plan.inputPreimages) if ((optionalPublic(input.path) ? byteDigest(optionalPublic(input.path)!) : null) !== input.digest) throw new Error(`PROPOSAL_INPUT_CHANGED: ${input.path}`);
  if (['enroll', 'init'].includes(plan.operation)) await recheckEnrollment(prepared);
  if (plan.operation === 'policy-renew') validateRenewal({ plan, before: view!.registry, after: registry, files: prepared.files }, new Date().toISOString());
  if (!recapture && ['policy-write', 'policy-renew'].includes(plan.operation)) await recheckPolicyPublication(prepared);
  for (const affected of plan.affectedProjects) {
    const old = view?.registry.projects.find(project => project.id === affected.projectId);
    if (!old || objectDigest(old) !== affected.beforeRecordDigest) throw new Error('PROPOSAL_RECORD_CHANGED');
    if (plan.operation === 'retire' && old.id === plan.projectId) {
      if (!plan.retirement || observeRetirement(old) !== plan.retirement.reason) throw new Error('RETIREMENT_DEATH_CHANGED'); continue;
    }
    if (!sameDirectoryIdentity(old.workspace, directoryIdentity(old.workspace.path)) || !sameDirectoryIdentity(old.artifactRoot, directoryIdentity(old.artifactRoot.path))
      || old.gitDir && !sameDirectoryIdentity(old.gitDir, directoryIdentity(old.gitDir.path))) throw new Error('PROPOSAL_IDENTITY_CHANGED');
    const layers = recapture ? [] : await acceptedPolicyLayers(old);
    if (['install', 'update', 'repair-state'].includes(plan.operation)) {
      const rootPath = projectControlPath(old.workspace.path, 'security/artifact-trust-root.json');
      const bytes = prepared.files.find(file => file.path === rootPath)?.after ?? optionalPublic(rootPath);
      if (!bytes || !project.acceptedRoot) throw new Error('PROPOSAL_ROOT_MISSING');
      const candidate = bootstrapCurrentTrustRoot(bytes, project.acceptedRoot.rootSha256, plan.operation === 'repair-state' ? 'accepted' : old.acceptedRoot ? 'candidate' : 'initial').root;
      if (old.acceptedRoot && plan.operation === 'update') {
        const oldBytes = checkedFile(join(accountPaths().security, 'roots', `${old.acceptedRoot.rootSha256}.json`), accountPaths().account.uid, 32 * 1024 * 1024);
        const previous = bootstrapCurrentTrustRoot(oldBytes, old.acceptedRoot.rootSha256, 'accepted').root;
        validateNextBody(previous, candidate.signed);
        const stateBefore = plan.acceptForward ? acceptedSnapshots(old).stateBytes : prepared.files.find(file => file.path === projectControlPath(old.workspace.path, 'security/artifact-trust-state.json'))?.before;
        if (!stateBefore) throw new Error('PROPOSAL_STATE_SNAPSHOT_MISSING');
        verifyRootTransition(oldBytes, bytes, parsePublicTrustState(stateBefore));
        const progress = inspectionProgress(candidate, previous);
        if (progress.missingPossession.length) throw new Error('ROOT_MEMBER_POSSESSION_REQUIRED');
      } else if (plan.operation === 'install') {
        const progress = inspectionProgress(candidate);
        if (candidate.signed.root.keyIds.some(id => !progress.newQuorum?.validIdentityIds.includes(id))) throw new Error('ROOT_MEMBER_POSSESSION_REQUIRED');
      } else if (plan.operation === 'repair-state' && canonicalJson(old.acceptedRoot) !== canonicalJson(project.acceptedRoot)) throw new Error('STATE_REPAIR_ROOT_CHANGED');
      assertReplacementHistory(project, candidate);
      if (!rootQuorumRevocation(prepared) && (await administrativeReadiness(old.workspace.path, candidate, project, registry, layers)).some(path => !path.usable)) throw new Error('ADMINISTRATIVE_PATH_UNUSABLE');
    }
  }
}
