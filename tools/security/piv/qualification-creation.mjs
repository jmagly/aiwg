// Track only exclusive creations, using bounded no-follow observations for refusal cleanup.
import { mkdirSync, openSync, closeSync, writeFileSync, readSync, fstatSync, lstatSync, constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { hash } from './qualification-evidence.mjs';
export const MAX_CREATION_BYTES = 1024 * 1024;
const identity = st => ({ dev: String(st.dev), inode: String(st.ino), birth: String(st.birthtimeNs), mode: String(st.mode), uid: String(st.uid) });
export function creationSnapshot(path) {
  let fd;
  try {
    const st = lstatSync(path, { bigint: true });
    if (st.isSymbolicLink() || !st.isDirectory() && !st.isFile()) return null;
    if (st.isDirectory()) return { ...identity(st), kind: 'directory' };
    if (st.size > BigInt(MAX_CREATION_BYTES) || st.nlink !== 1n) return null;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd, { bigint: true }), bytes = Buffer.alloc(MAX_CREATION_BYTES + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, null);
      if (!count) break;
      size += count;
    }
    const after = fstatSync(fd, { bigint: true }), named = lstatSync(path, { bigint: true });
    if (size > MAX_CREATION_BYTES || BigInt(size) !== st.size || [opened, after, named].some(s =>
      JSON.stringify(identity(s)) !== JSON.stringify(identity(st)) || s.size !== st.size || s.mtimeNs !== st.mtimeNs || s.ctimeNs !== st.ctimeNs)) return null;
    return { ...identity(st), kind: 'file', digest: hash(bytes.subarray(0, size)) };
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}
export function creationManifest(ctx) {
  const entries = [], path = join(ctx.staging, 'creation-manifest.jsonl');
  writeFileSync(path, '', { mode: 0o600, flag: 'wx' });
  const logIdentity = creationSnapshot(path);
  let log = '';
  const record = (resource, before = creationSnapshot(resource)) => {
    const entry = { path: resource, before };
    entries.push(entry);
    const line = JSON.stringify(entry) + '\n';
    const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
    try {
      const current = { ...identity(fstatSync(fd, { bigint: true })), kind: 'file', digest: logIdentity.digest };
      if (JSON.stringify(current) !== JSON.stringify(logIdentity)) throw new Error('PIV_CREATION_MANIFEST_CHANGED');
      writeFileSync(fd, line); log += line;
    } finally { closeSync(fd); }
    return true;
  };
  const directory = resource => {
    try { mkdirSync(resource, { mode: 0o700 }); }
    catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    return record(resource);
  };
  const file = (resource, bytes) => {
    let fd;
    try { fd = openSync(resource, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    const created = { ...identity(fstatSync(fd, { bigint: true })), kind: 'file', digest: hash(bytes) };
    try { writeFileSync(fd, bytes); }
    catch (error) { record(resource, null); throw error; }
    finally { closeSync(fd); }
    return record(resource, created);
  };
  const parents = resource => {
    try { lstatSync(resource); }
    catch (error) { if (error.code !== 'ENOENT') throw error; parents(dirname(resource)); directory(resource); }
  };
  return { entries, directory, file, parents, record,
    logUnchanged: () => JSON.stringify(creationSnapshot(path)) === JSON.stringify({ ...logIdentity, digest: hash(log) }),
    logPath: path };
}
