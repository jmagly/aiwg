// Lock-free, double-sampled host metadata reads for verification; never creates state or lock files.
import { realpathSync } from 'node:fs';
import { runtime } from '../effects/host-registry/runtime.mjs';
import { assertAccount, checkedAncestors, checkedFile, missing, digest } from '../effects/host-registry/files.mjs';
import { parseProtectedJson } from '../effects/host-registry/json.mjs';
import { validateRegistry, validateShape } from '../effects/host-registry/schema.mjs';
import { workspaceGitDir } from '../effects/host-registry/workspace-identity.mjs';
import { directoryIdentity, sameDirectoryIdentity, sameFilesystemIdentity } from '../effects/host-registry/identity.mjs';
import { projectControlPath, resolveProjectAiwgDir } from '../config/project-artifacts-runtime.mjs';
import { readPublicFile, parsePublicJson } from './trust-public-io.js';
import { canonicalJson } from './artifact-trust.js';

export class PublicHostReadError extends Error {
  constructor(code, exitCode = 6) { super(code); this.code = code; this.exitCode = exitCode; }
}
const refuse = (code, exitCode) => { throw new PublicHostReadError(code, exitCode); };
export function publicWorkerChannel() {
  if (Object.hasOwn(process.env, 'AIWG_ROLE_BOUNDARY')) return true;
  try { runtime.fs.lstatSync('/run/aiwg-role/boundary'); return true; }
  catch (error) { if (missing(error)) return false; throw error; }
}
function absent(file) {
  try { runtime.fs.lstatSync(file); return false; }
  catch (error) { if (missing(error)) return true; throw error; }
}
export function readPublicHostContext(workspace, required = false) {
  if (publicWorkerChannel()) refuse('ROLE_BOUNDARY_HOST_AUTHORITY_UNAVAILABLE', 7);
  if (runtime.platform() === 'win32') {
    if (required) refuse('HOST_ACCEPTANCE_UNAVAILABLE', 7);
    return null;
  }
  const paths = assertAccount();
  if (absent(paths.security)) {
    if (required) refuse('HOST_ACCEPTANCE_UNAVAILABLE', 7);
    return null;
  }
  const recheck = checkedAncestors(paths.security, paths.account.uid, paths.security);
  const pending = () => {
    if (!absent(paths.journal)) {
      validateShape('journal', parseProtectedJson(checkedFile(paths.journal, paths.account.uid)));
      refuse('HOST_TRANSACTION_PENDING', 5);
    }
    if (!absent(paths.lock)) refuse('HOST_TRANSACTION_PENDING', 5);
  };
  pending();
  if (absent(paths.registry)) {
    if (required) refuse('HOST_ACCEPTANCE_UNAVAILABLE', 7);
    return null;
  }
  const bytes = checkedFile(paths.registry, paths.account.uid);
  const registry = validateRegistry(parseProtectedJson(bytes));
  const actual = realpathSync(workspace);
  const identity = directoryIdentity(actual);
  const project = registry.projects.find(entry => entry.workspace.path === actual || sameFilesystemIdentity(entry.workspace, identity));
  if (project && project.workspace.path !== actual) refuse('HOST_PROJECT_REBIND_REQUIRED');
  if (!project) {
    for (const tombstone of registry.tombstones.filter(t => t.kind === 'project')) {
      const recordBytes = checkedFile(`${paths.security}/retired/${tombstone.recordDigest.slice(7)}.json`, paths.account.uid);
      const record = parseProtectedJson(recordBytes);
      if (digest(Buffer.from(canonicalJson(record))) !== tombstone.recordDigest) refuse('HOST_RETIRED_RECORD_INVALID');
      if (record.workspace.path === actual || sameFilesystemIdentity(record.workspace, identity)) refuse('HOST_PROJECT_RETIRED', 2);
    }
    if (required) refuse('HOST_PROJECT_NOT_ENROLLED', 3);
    return null;
  }
  if (!sameDirectoryIdentity(project.workspace, directoryIdentity(actual))) refuse('HOST_PROJECT_IDENTITY_MISMATCH');
  if (!sameDirectoryIdentity(project.artifactRoot, directoryIdentity(resolveProjectAiwgDir(actual)))) refuse('HOST_ARTIFACT_ROOT_MISMATCH');
  const currentGitDir = workspaceGitDir(actual);
  if ((project.gitDir === null) !== (currentGitDir === null) || project.gitDir && !sameDirectoryIdentity(project.gitDir, directoryIdentity(currentGitDir))) refuse('HOST_PROJECT_IDENTITY_MISMATCH');
  pending(); recheck();
  if (digest(checkedFile(paths.registry, paths.account.uid)) !== digest(bytes)) refuse('HOST_REGISTRY_CHANGED');
  return { registry, project, digest: digest(bytes) };
}
export function verificationHostContext(workspace, rootFile, stateFile, rootBytes, state, explicit = false) {
  if (publicWorkerChannel()) {
    if (explicit) refuse('ROLE_BOUNDARY_HOST_AUTHORITY_UNAVAILABLE', 7);
    return { mode: 'public-read-only', context: null };
  }
  let selectedWorkspace = workspace;
  if (runtime.platform() !== 'win32') {
    const paths = assertAccount();
    if (!absent(paths.registry)) {
      const bytes = checkedFile(paths.registry, paths.account.uid);
      const registry = validateRegistry(parseProtectedJson(bytes));
      const alias = (a, b) => {
        try { const x = runtime.fs.statSync(a, { bigint: true }), y = runtime.fs.statSync(b, { bigint: true }); return x.dev === y.dev && x.ino === y.ino; }
        catch (error) { if (missing(error)) return false; throw error; }
      };
      const matches = registry.projects.filter(p => alias(rootFile, projectControlPath(p.workspace.path, 'security/artifact-trust-root.json'))
        || alias(stateFile, projectControlPath(p.workspace.path, 'security/artifact-trust-state.json')));
      if (matches.length > 1) refuse('HOST_CONTROL_PATH_AMBIGUOUS');
      if (matches.length) selectedWorkspace = matches[0].workspace.path;
    }
  }
  const root = projectControlPath(selectedWorkspace, 'security/artifact-trust-root.json');
  const liveState = projectControlPath(selectedWorkspace, 'security/artifact-trust-state.json');
  const aliases = (file, live) => {
    try {
      const a = runtime.fs.statSync(file), b = runtime.fs.statSync(live);
      return a.dev === b.dev && a.ino === b.ino;
    } catch (error) { if (missing(error)) return false; throw error; }
  };
  const live = aliases(rootFile, root) || aliases(stateFile, liveState);
  if (!explicit && (!live || runtime.platform() === 'win32')) return { mode: 'public-read-only', context: null };
  const context = readPublicHostContext(selectedWorkspace, explicit);
  if (!context) return { mode: 'public-read-only', context: null };
  if (!aliases(rootFile, root) || !aliases(stateFile, liveState)) refuse('HOST_ROOT_MISMATCH');
  const accepted = context.project.acceptedRoot;
  if (!accepted) refuse('HOST_ROOT_NOT_ACCEPTED', 3);
  if (!state || state.rootVersion !== accepted.version || state.rootSha256 !== accepted.rootSha256
    || digest(rootBytes) !== `sha256:${accepted.rootSha256}`) refuse('HOST_ROOT_MISMATCH');
  if (context.project.acceptedStateDigest && digest(readPublicFile(stateFile)) !== context.project.acceptedStateDigest) refuse('HOST_ROOT_MISMATCH');
  if (digest(readPublicFile(rootFile)) !== digest(rootBytes)
    || canonicalJson(parsePublicJson(readPublicFile(stateFile))) !== canonicalJson(state)) refuse('HOST_ROOT_MISMATCH');
  return { mode: 'host-accepted', context };
}

export function approvalPublicIdentity(workspace, principal, tier, prospective) {
  const context = readPublicHostContext(workspace, true);
  const tuple = context.project.approvals.find(item => item.principal === principal && item.tier === tier);
  if (prospective && tuple && tuple.providerRef !== prospective) refuse('HOST_APPROVAL_REBIND_REQUIRED');
  const provider = context.registry.providers.find(item => item.id === (prospective ?? tuple?.providerRef
    ?? (context.project.approvalPolicy === 'legacy-bound' ? context.project.routine.custom?.providerRef : undefined)));
  if (!provider) refuse('HOST_APPROVAL_PUBLIC_IDENTITY_MISSING', 3);
  if (tuple && provider.publicSpkiDer !== tuple.publicSpkiDer) refuse('HOST_APPROVAL_IDENTITY_MISMATCH');
  return { publicSpkiDer: provider.publicSpkiDer, project: context.project.project };
}
