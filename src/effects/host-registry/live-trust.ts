// Validate the fixed live pair against an already protected project record without taking another lock.
import { projectControlPath } from '../../config/project-artifacts.js';
import { preimage } from './transaction-files.mjs';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { bootstrapCurrentTrustRoot } from './current-root.js';
import { parsePublicTrustState } from './trust-state.js';
import type { HostProject } from './schema-types.js';
export function matchedProjectTrust(project: HostProject, now = new Date().toISOString()) {
  if (!project.acceptedRoot) throw new Error('HOST_ROOT_NOT_ACCEPTED');
  const rootPath = projectControlPath(project.workspace.path, 'security/artifact-trust-root.json');
  const statePath = projectControlPath(project.workspace.path, 'security/artifact-trust-state.json');
  const uid = accountPaths().account.uid;
  const rootBytes = preimage(rootPath, uid), stateBytes = checkedFile(statePath, uid, 32 * 1024 * 1024);
  if (!rootBytes) throw new Error('HOST_ROOT_MISMATCH');
  const root = bootstrapCurrentTrustRoot(rootBytes, project.acceptedRoot.rootSha256, 'accepted', now).root;
  const state = parsePublicTrustState(stateBytes);
  if (root.signed.version !== project.acceptedRoot.version || state.rootVersion !== project.acceptedRoot.version || state.rootSha256 !== project.acceptedRoot.rootSha256
    || project.acceptedStateDigest && digest(stateBytes) !== project.acceptedStateDigest || Date.parse(state.trustedTime) > Date.parse(now)) throw new Error('HOST_ROOT_MISMATCH');
  if (!preimage(rootPath, uid)?.equals(rootBytes) || !checkedFile(statePath, uid, 32 * 1024 * 1024).equals(stateBytes)) throw new Error('HOST_ROOT_CHANGED');
  return { root, rootBytes, state, stateBytes };
}
