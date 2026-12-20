// Checked public control-file publication and archive-before-delete recovery for the host journal.
import { dirname, join, basename, resolve, isAbsolute } from 'node:path';
import { runtime } from './runtime.mjs';
import { refuse } from './errors.mjs';
import { assertDarwinAcl, checkedAncestors, checkedFile, digest, fsyncDirectory, missing, same, atomicPublish } from './files.mjs';
export const matches = (bytes, expected) => bytes === null ? expected === null : digest(bytes) === expected;
export function preimage(path, uid) {
  checkedAncestors(dirname(path), uid);
  const fs = runtime.fs;
  let before;
  try { before = fs.lstatSync(path); } catch (error) { if (missing(error)) return null; throw error; }
  const valid = st => st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.uid === uid && !(st.mode & 0o022) && !(st.mode & 0o7000);
  if (!valid(before) || before.size > 32 * 1024 * 1024) refuse('HOST_TRANSACTION_INPUT_UNSAFE', path);
  assertDarwinAcl(path);
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    if (!valid(opened) || !same(before, opened)) refuse('HOST_TRANSACTION_INPUT_CHANGED', path);
    const bytes = Buffer.alloc(opened.size + 1);
    let length = 0;
    while (length < bytes.length) { const count = fs.readSync(fd, bytes, length, bytes.length - length, null); if (!count) break; length += count; }
    const after = fs.fstatSync(fd);
    if (length !== opened.size || !same(opened, after) || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs
      || !same(after, fs.lstatSync(path))) refuse('HOST_TRANSACTION_INPUT_CHANGED', path);
    return bytes.subarray(0, length);
  } finally { fs.closeSync(fd); }
}
export function archiveEntry(journal, file) {
  const index = journal.files.indexOf(file);
  // A7's closed representation uses the earlier create entry itself as the archive linkage.
  const entries = journal.files.slice(0, index).filter(entry => entry.beforeDigest === null && entry.beforeCopy === null
    && entry.afterDigest === file.beforeDigest && entry.path.includes(`/trust-archive/${journal.id}/`)
    && new RegExp(`^${file.beforeDigest.slice(7)}-artifact-trust-(root|state)\\.json$`).test(basename(entry.path)));
  if (!entries.length) entries.push(...journal.files.slice(0, index).filter(entry => entry.beforeDigest === null && entry.afterDigest === file.beforeDigest && entry.path.endsWith(`/trust-archive/${journal.id}/${basename(file.path)}`)));
  if (!entries.length) refuse('HOST_TRANSACTION_ARCHIVE_REQUIRED', `${file.path}; ${join(dirname(file.path), 'trust-archive', journal.id, file.path.split('/').at(-1))}`);
  return entries[0];
}
export function validateFileTargets(paths, journal) {
  const seen = new Set();
  for (const file of journal.files) {
    if (!isAbsolute(file.path) || resolve(file.path) !== file.path || file.path.includes('\\')) refuse('HOST_TRANSACTION_TARGET_INVALID');
    if (seen.has(file.path) || file.path === paths.registry || file.path === paths.journal) refuse('HOST_TRANSACTION_TARGET_INVALID');
    seen.add(file.path);
    const qualification = journal.operation === 'register' && file.beforeDigest === null && file.afterDigest
      && file.path === join(paths.security, 'qualification', `${file.afterDigest.slice(7)}.json`);
    if (file.path.startsWith(`${paths.security}/`) && !qualification && !new RegExp(`^${paths.security.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(?:policies|roots|states|retired|histories)/[a-f0-9]{64}\\.json$`).test(file.path)) refuse('HOST_TRANSACTION_TARGET_INVALID');
    if (file.afterDigest === null) archiveEntry(journal, file);
  }
}
function archiveMatches(paths, archive, expected) {
  try {
    checkedAncestors(dirname(archive.path), paths.account.uid, dirname(archive.path));
    return matches(checkedFile(archive.path, paths.account.uid, 32 * 1024 * 1024), expected);
  } catch (error) { if (missing(error)) return false; throw error; }
}
export function verifyDeletionArchives(paths, journal) {
  for (const file of journal.files) if (file.afterDigest === null) {
    const archive = archiveEntry(journal, file);
    if (!archiveMatches(paths, archive, file.beforeDigest)) refuse('HOST_TRANSACTION_ARCHIVE_INVALID', `${file.path}; ${archive.path}`);
  }
}
export function publishFiles(paths, journal, forward) {
  // Restore in reverse: restore originals before removing their newly created archive copies.
  for (const file of forward ? journal.files : [...journal.files].reverse()) {
    const expected = forward ? file.afterDigest : file.beforeDigest;
    const copy = forward ? file.afterCopy : file.beforeCopy;
    if (expected === null) {
      if (forward) {
        const archive = archiveEntry(journal, file);
        if (!archiveMatches(paths, archive, file.beforeDigest)) refuse('HOST_TRANSACTION_ARCHIVE_INVALID', `${file.path}; ${archive.path}`);
      }
      try { runtime.fs.unlinkSync(file.path); fsyncDirectory(dirname(file.path)); } catch (error) { if (!missing(error)) throw error; }
    } else {
      const bytes = checkedFile(copy, paths.account.uid, 32 * 1024 * 1024);
      if (!matches(bytes, expected)) refuse('HOST_TRANSACTION_SNAPSHOT_INVALID');
      // Existing public root/config inputs may be 0644; revalidate, then publish a private replacement.
      const current = preimage(file.path, paths.account.uid);
      if (matches(current, expected)) continue;
      publishControlFile(file.path, bytes, paths.account.uid);
    }
  }
}
export function publishControlFile(path, bytes, uid) {
  // atomicPublish's target check is private; a checked public target is replaced through the same durable primitive.
  if (preimage(path, uid) !== null) {
    const fs = runtime.fs, parent = dirname(path);
    const recheck = checkedAncestors(parent, uid);
    const temp = join(parent, `.control-${crypto.randomUUID()}.tmp`);
    atomicPublish(temp, bytes, uid, false);
    try { recheck(); preimage(path, uid); fs.renameSync(temp, path); fsyncDirectory(parent); }
    finally { try { fs.unlinkSync(temp); } catch (error) { if (!missing(error)) throw error; } }
  } else atomicPublish(path, bytes, uid, false);
}
export function verifyFiles(paths, journal, forward) {
  for (const file of journal.files) if (!matches(preimage(file.path, paths.account.uid), forward ? file.afterDigest : file.beforeDigest)) refuse('HOST_TRANSACTION_PREIMAGE_CONFLICT', file.path);
}
