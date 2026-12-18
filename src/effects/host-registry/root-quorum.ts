import { parsePublicTrustState } from './trust-state.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
// Only a validated, body-exact appended revocation may use old/new root quorum instead of an administrative receipt.
import { isPureRevocationAppend } from '../../security/trust-root-diff.js';
import { verifyRootTransition } from '../../security/artifact-trust.js';
import { projectControlPath } from '../../config/project-artifacts.js';
import { objectDigest, type PreparedOperation } from './operation.js';
export function rootQuorumRevocation(prepared: PreparedOperation): boolean {
  if (prepared.plan.operation !== 'update' || prepared.plan.acceptForward || !prepared.view) return false;
  const old = prepared.view.registry.projects.find(project => project.id === prepared.project.id);
  if (!old?.acceptedRoot || !prepared.project.acceptedRoot) return false;
  const rootFile = prepared.files.find(file => file.path === projectControlPath(old.workspace.path, 'security/artifact-trust-root.json'));
  const stateFile = prepared.files.find(file => file.path === projectControlPath(old.workspace.path, 'security/artifact-trust-state.json'));
  if (!rootFile?.before || !rootFile.after || !stateFile?.before) return false;
  const current = bootstrapCurrentTrustRoot(rootFile.before, old.acceptedRoot.rootSha256, 'accepted').root;
  const candidate = bootstrapCurrentTrustRoot(rootFile.after, prepared.project.acceptedRoot.rootSha256, 'candidate').root;
  verifyRootTransition(rootFile.before, rootFile.after, parsePublicTrustState(stateFile.before));
  if (!isPureRevocationAppend(current, candidate)) return false;
  const expected = structuredClone(prepared.view.registry); expected.revision++;
  const project = expected.projects.find(project => project.id === old.id)!;
  project.acceptedRoot = prepared.project.acceptedRoot; project.acceptedStateDigest = prepared.project.acceptedStateDigest;
  if (objectDigest(expected) !== objectDigest(prepared.registry)) throw new Error('MIXED_ROOT_REVOCATION_TRANSACTION_REFUSED');
  return true;
}
