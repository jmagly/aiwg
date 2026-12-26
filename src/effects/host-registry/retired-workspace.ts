// Adoption and qualification share the permanent retired-workspace identity refusal.
import { join } from 'node:path';
import { accountPaths, checkedFile } from './files.mjs';
import { parseProtectedJson } from './json.mjs';
import { objectDigest } from './operation.js';
import { sameFilesystemIdentity } from './identity.mjs';
import type { HostRegistry, HostDirectory, HostProject } from './schema-types.js';
export function assertWorkspaceNotRetired(registry: HostRegistry, identity: HostDirectory): void {
  for (const tombstone of registry.tombstones.filter(t => t.kind === 'project')) {
    const paths = accountPaths();
    const bytes = checkedFile(join(paths.security, 'retired', `${tombstone.recordDigest.slice(7)}.json`), paths.account.uid);
    const record = parseProtectedJson(bytes) as HostProject;
    if (objectDigest(record) !== tombstone.recordDigest) throw new Error('HOST_RETIRED_RECORD_INVALID');
    if (record.workspace.path === identity.path || sameFilesystemIdentity(record.workspace, identity)) throw new Error('PROJECT_RETIRED: use old-authority gated reactivation');
  }
  const { path: _path, ...physical } = identity;
  const id = `project-${objectDigest(physical).slice(7, 62)}`;
  if (registry.tombstones.some(t => t.kind === 'project' && t.id === id)) throw new Error('PROJECT_RETIRED: use old-authority gated reactivation');
}
