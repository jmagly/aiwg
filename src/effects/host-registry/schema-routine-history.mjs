// Read mutable routine history only at strict enrollment and commit, naming any unreadable project.
import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { readPublicFile, PUBLIC_LIMIT } from '../../security/trust-public-file.mjs';
import { parseProtectedJson } from './json.mjs';
export function routineHistorySpkis(registry, validateRing) {
  const keys = new Set();
  for (const project of registry.projects) for (const subsystem of ['review', 'job', 'delivery', 'custom']) {
    const path = join(project.artifactRoot.path, 'effects', subsystem, 'keyring.json');
    try {
      // Only an absent, unenrolled subsystem is optional. A dangling link is an invalid input.
      try { lstatSync(path); }
      catch (error) { if (error.code === 'ENOENT' && !project.routine[subsystem]) continue; throw error; }
      const ring = parseProtectedJson(readPublicFile(path), PUBLIC_LIMIT);
      validateRing(ring, { tenant: project.tenant, project: project.project, subsystem });
      for (const key of ring.keys) keys.add(key.publicKey);
    } catch { throw new Error(`ROUTINE_KEY_HISTORY_UNAVAILABLE: project ${project.id} (${project.workspace.path}) / ${subsystem}`); }
  }
  return [...keys];
}
