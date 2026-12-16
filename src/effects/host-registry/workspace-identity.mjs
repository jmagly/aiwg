// Resolve current Git routing instead of checking only the stale registered pathname.
import { join, resolve } from 'node:path';
import { runtime } from './runtime.mjs';
import { directoryIdentity, projectIdentity, sameDirectoryIdentity } from './identity.mjs';
import { readPublicFile } from '../../security/trust-public-io.js';
import { resolveProjectAiwgDir } from '../../config/project-artifacts-runtime.mjs';
export function workspaceGitDir(workspace) {
  const path = join(workspace, '.git');
  let stat;
  try { stat = runtime.fs.lstatSync(path); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (stat.isDirectory() && !stat.isSymbolicLink()) return path;
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('HOST_GITDIR_UNSAFE');
  const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(readPublicFile(path).toString('utf8'));
  if (!match) throw new Error('HOST_GITDIR_UNSAFE');
  return resolve(workspace, match[1]);
}
export function workspaceIdentity(workspace) {
  return projectIdentity({ workspace, gitDir: workspaceGitDir(workspace), artifactRoot: resolveProjectAiwgDir(workspace) });
}
export function assertWorkspaceIdentity(project) {
  const actual = workspaceIdentity(project.workspace.path);
  if (!sameDirectoryIdentity(project.workspace, actual.workspace) || !sameDirectoryIdentity(project.artifactRoot, actual.artifactRoot)
    || (project.gitDir === null) !== (actual.gitDir === null) || project.gitDir && !sameDirectoryIdentity(project.gitDir, actual.gitDir)) throw new Error('HOST_PROJECT_IDENTITY_CHANGED');
}
export function observedDirectory(path) {
  try { return directoryIdentity(path); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
