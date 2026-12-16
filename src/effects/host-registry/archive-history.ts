// Digest-bound host archive histories; only the adoption ceremony may hold a mutable unpublished history.
import { join } from 'node:path';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { parsePublicJson } from '../../security/trust-public-io.js';
import { canonicalJson } from '../../security/artifact-trust.js';
import { validateShape } from './schema.mjs';
import { immutableSnapshot } from './immutable-snapshot.js';
import type { MutationFile } from './operation.js';
import type { HostArchivedTrust, HostArchiveHistory } from './schema-types.js';
const staging = new WeakMap<HostArchivedTrust, HostArchiveHistory>();
export function stageArchiveHistory(archive: HostArchivedTrust, history: HostArchiveHistory): void { staging.set(archive, history); }
export function archivedHistory(archive: HostArchivedTrust): HostArchiveHistory {
  const staged = staging.get(archive); if (staged) return staged;
  const paths = accountPaths();
  const bytes = checkedFile(join(paths.security, 'histories', `${archive.historyDigest.slice(7)}.json`), paths.account.uid, 32 * 1024 * 1024);
  if (digest(bytes) !== archive.historyDigest) throw new Error('ARCHIVED_NEGATIVE_HISTORY_INVALID');
  const history = validateShape<HostArchiveHistory>('archiveHistory', parsePublicJson(bytes));
  if (history.highestRootVersion !== archive.highestRootVersion) throw new Error('ARCHIVED_NEGATIVE_HISTORY_INVALID');
  return history;
}
export function snapshotArchiveHistory(archive: HostArchivedTrust, files: MutationFile[]): void {
  const history = staging.get(archive); if (!history) return;
  const oldPath = archive.historyDigest ? join(accountPaths().security, 'histories', `${archive.historyDigest.slice(7)}.json`) : null;
  if (oldPath) { const index = files.findIndex(f => f.path === oldPath); if (index >= 0) files.splice(index, 1); }
  const bytes = Buffer.from(canonicalJson(history) + '\n');
  archive.historyDigest = digest(bytes);
  archive.highestRootVersion = history.highestRootVersion;
  files.push(immutableSnapshot(join(accountPaths().security, 'histories', `${archive.historyDigest.slice(7)}.json`), bytes));
}
