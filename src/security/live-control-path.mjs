// File identities, including case aliases and hard links, define live enrolled control directories.
import { dirname, resolve } from 'node:path';
import { runtime } from '../effects/host-registry/runtime.mjs';
import { assertAccount, checkedFile, missing } from '../effects/host-registry/files.mjs';
import { parseProtectedJson } from '../effects/host-registry/json.mjs';
import { validateRegistry } from '../effects/host-registry/schema.mjs';
import { projectControlPath } from '../config/project-artifacts-runtime.mjs';
export function insideLiveControlDirectory(path) {
  const roots = new Set();
  if (runtime.platform() !== 'win32') {
    const paths = assertAccount();
    try {
      const registry = validateRegistry(parseProtectedJson(checkedFile(paths.registry, paths.account.uid)));
      for (const project of registry.projects) roots.add(projectControlPath(project.workspace.path, 'security'));
    } catch (error) { if (!missing(error)) throw error; }
  }
  // Preserve the public-authoring boundary for unenrolled projects too.
  for (let parent = resolve(path); ; parent = dirname(parent)) {
    roots.add(projectControlPath(parent, 'security'));
    if (parent === dirname(parent)) break;
  }
  const identities = [];
  for (const root of roots) {
    try { identities.push(runtime.fs.statSync(root, { bigint: true })); }
    catch (error) { if (!missing(error)) throw error; }
  }
  for (let parent = runtime.fs.realpathSync(path); ; parent = dirname(parent)) {
    const stat = runtime.fs.statSync(parent, { bigint: true });
    if (identities.some(root => root.dev === stat.dev && root.ino === stat.ino)) return true;
    if (parent === dirname(parent)) return false;
  }
}
