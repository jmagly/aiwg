// Bound and fingerprint pre-launch Git dirt without opening symlink targets.
import { createHash } from 'node:crypto';
import { openSync, closeSync, fstatSync, lstatSync, readSync, readlinkSync, opendirSync, constants } from 'node:fs';

export const scopeSnapshotLimits = { files: 4096, bytes: 64 * 1024 * 1024, metadataBytes: 768 * 1024 };
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const hash = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const missing = { type: 'missing', mode: 0, digest: hash('') };
const fail = dimension => { throw new Error(`Worker scope snapshot ${dimension} limit exceeded`); };

export function snapshotBudget() { return { files: 0, bytes: 0, metadataBytes: 0 }; }

export function fingerprintScopePath(cwd, filename, budget = snapshotBudget(), excluded = () => false) {
  if (++budget.files > scopeSnapshotLimits.files) fail('file count');
  const parts = filename.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('Unsafe worker scope path');
  const descriptors = [];
  const consume = size => {
    budget.bytes += size;
    if (budget.bytes > scopeSnapshotLimits.bytes) fail('content bytes');
  };
  try {
    descriptors.push(openSync(cwd, directoryFlags));
    try { readlinkSync(`/proc/self/fd/${descriptors[0]}`); }
    catch { throw new Error('Worker scope snapshot requires Linux no-follow directory descriptors'); }
    for (const [index, part] of parts.entries()) {
      // Pin each directory inode: O_NOFOLLOW on a leaf alone cannot prevent
      // following an ancestor swapped to a symlink during inspection.
      const path = `/proc/self/fd/${descriptors.at(-1)}/${part}`;
      const info = lstatSync(path, { bigint: true });
      const mode = Number(info.mode & 0o7777n);
      if (info.isSymbolicLink()) {
        const target = readlinkSync(path, { encoding: 'buffer' }); consume(target.length);
        return { type: index === parts.length - 1 ? 'symlink' : `ancestor-symlink:${index}`, mode, digest: hash(target) };
      }
      if (index < parts.length - 1) {
        descriptors.push(openSync(path, directoryFlags)); continue;
      }
      if (info.isDirectory()) {
        const fd = openSync(path, directoryFlags); descriptors.push(fd);
        const digest = createHash('sha256');
        const directory = opendirSync(`/proc/self/fd/${fd}`), names = [];
        try {
          let entry;
          while ((entry = directory.readSync())) {
            if (excluded(`${filename}/${entry.name}`)) continue;
            if (budget.files + names.length >= scopeSnapshotLimits.files) fail('file count');
            consume(Buffer.byteLength(entry.name)); names.push(entry.name);
          }
        } finally { directory.closeSync(); }
        for (const name of names.sort()) {
          const child = fingerprintScopePath(cwd, `${filename}/${name}`, budget, excluded);
          digest.update(JSON.stringify([name, child]));
        }
        const after = fstatSync(fd, { bigint: true });
        if (after.dev !== info.dev || after.ino !== info.ino || after.mode !== info.mode
          || after.mtimeNs !== info.mtimeNs || after.ctimeNs !== info.ctimeNs) throw new Error('Worker scope directory changed during hashing');
        return { type: 'directory', mode, digest: `sha256:${digest.digest('hex')}` };
      }
      if (!info.isFile()) throw new Error('Unsupported worker scope file type');
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      descriptors.push(fd);
      const before = fstatSync(fd, { bigint: true });
      if (!before.isFile() || before.dev !== info.dev || before.ino !== info.ino) throw new Error('Worker scope path changed during hashing');
      if (before.size > BigInt(scopeSnapshotLimits.bytes - budget.bytes)) fail('content bytes');
      const digest = createHash('sha256'), buffer = Buffer.allocUnsafe(65536);
      let size;
      while ((size = readSync(fd, buffer, 0, buffer.length, null))) { consume(size); digest.update(buffer.subarray(0, size)); }
      const after = fstatSync(fd, { bigint: true });
      if (before.size !== after.size || before.mode !== after.mode || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
        throw new Error('Worker scope file changed during hashing');
      }
      return { type: 'file', mode: Number(after.mode & 0o7777n), digest: `sha256:${digest.digest('hex')}` };
    }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return { ...missing };
    throw error;
  } finally { for (const fd of descriptors.reverse()) closeSync(fd); }
}

export function captureScopeSnapshot(cwd, filenames, excluded = () => false) {
  const budget = snapshotBudget(), snapshot = Object.create(null);
  for (const filename of filenames) {
    if (excluded(filename)) continue;
    const value = fingerprintScopePath(cwd, filename, budget, excluded);
    budget.metadataBytes += Buffer.byteLength(JSON.stringify([filename, value]));
    if (budget.metadataBytes > scopeSnapshotLimits.metadataBytes) fail('metadata bytes');
    snapshot[filename] = value;
  }
  return snapshot;
}

export function sameScopeFingerprint(left, right) {
  return left?.type === right?.type && left?.mode === right?.mode && left?.digest === right?.digest;
}
