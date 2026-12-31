/** Linux descriptor-relative audit I/O. Never resolve the destination pathname
 * again for a read, temporary file, rename, cleanup or directory sync. */
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { observeWrittenFile } from '../storage/written-files.js';
import { integrityError } from './errors.js';
import { checkedAncestors, missing } from './host-registry/files.mjs';

export const auditLimit = 16 * 1024 ** 2;
const unsafe = () => integrityError('decision-path', 'Unsafe or changed decision file path');
const directoryFlags = constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY;
const ref = (fd: number) => '/proc/self/fd/' + fd;

function sameFile(fd: number, path: string) {
  const opened = fstatSync(fd, { bigint: true });
  const named = lstatSync(path, { bigint: true });
  if (opened.ino !== named.ino || opened.dev !== named.dev) throw unsafe();
}

// Limit the actual read as well as the initial size. A file can grow after open.
type ReadKind = 'input' | 'audit' | 'external' | 'legacy';
function readRegular(path: string, limit: number, kind: ReadKind): Buffer | undefined {
  let fd: number;
  try { fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK); }
  catch (error) { if (missing(error)) return undefined; throw unsafe(); }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || (kind !== 'legacy' && st.nlink !== 1) || st.size > limit
      || kind === 'audit' && (st.uid !== process.getuid!() || st.mode & 0o022)) throw unsafe();
    const bytes = Buffer.alloc(st.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const n = readSync(fd, bytes, length, bytes.length - length, null);
      if (!n) break;
      length += n;
    }
    const after = fstatSync(fd);
    if (length !== st.size || after.size !== st.size || after.ctimeMs !== st.ctimeMs || after.mtimeMs !== st.mtimeMs
      || after.nlink !== st.nlink) throw unsafe();
    sameFile(fd, path);
    return bytes.subarray(0, length);
  } catch { throw unsafe(); }
  finally { closeSync(fd); }
}

function pinParent(file: string, protectedPath: boolean) {
  const parent = dirname(file);
  let dir = openSync('/', directoryFlags);
  try {
    const checkAncestors = protectedPath ? checkedAncestors(parent, process.getuid!()) : undefined;
    const recheck = () => {
      try { checkAncestors?.(); } catch { throw unsafe(); }
    };
    for (const part of parent.slice(1).split('/').filter(Boolean)) {
      const next = openSync(join(ref(dir), part), directoryFlags);
      closeSync(dir);
      dir = next;
    }
    recheck();
    sameFile(dir, parent);
    return { dir, recheck, path: join(ref(dir), basename(file)) };
  } catch { closeSync(dir); throw unsafe(); }
}

// Outside the project, detached inputs and legacy chains need no signing authority.
export function readDecisionFile(file: string, limit: number, kind: ReadKind, allowMissing = false) {
  let bytes: Buffer | undefined;
  if (process.platform === 'linux') {
    const { dir, path, recheck } = pinParent(file, kind === 'input' || kind === 'audit');
    try {
      bytes = readRegular(path, limit, kind);
      recheck();
    } finally { closeSync(dir); }
  } else {
    // Legacy unsigned verification remains available on non-signing platforms.
    bytes = readRegular(file, limit, kind === 'legacy' ? 'legacy' : 'external');
  }
  if (!bytes && !allowMissing) throw unsafe();
  return bytes ?? Buffer.alloc(0);
}

export function pinDecisionAudit(file: string) {
  const { dir, path, recheck } = pinParent(file, true);

  function read() {
    recheck();
    const bytes = readRegular(path, auditLimit, 'audit');
    recheck();
    return bytes;
  }

  async function publish(before: Buffer | undefined, contents: string,
    authorize: (commit: (check: () => void) => void) => Promise<void>) {
    if (Buffer.byteLength(contents) > auditLimit) throw integrityError('decision-size');
    const temp = join(ref(dir), '.decision-' + randomUUID() + '.tmp');
    const fd = openSync(temp, 'wx', 0o600);
    let renamed = false;
    try {
      writeFileSync(fd, contents);
      fsyncSync(fd);
      await authorize(check => {
        const current = read();
        if (before ? !current?.equals(before) : current !== undefined) throw integrityError('decision-stale-head');
        sameFile(fd, temp);
        if (fstatSync(fd).nlink !== 1) throw unsafe();
        recheck();
        check();
        renameSync(temp, path);
        renamed = true;
        fsyncSync(dir);
      });
      if (!renamed) throw unsafe();
    } finally {
      closeSync(fd);
      if (!renamed) {
        try { unlinkSync(temp); } catch (error) { if (!missing(error)) throw error; }
      }
    }
    await observeWrittenFile(file);
  }
  return { read, publish, syncDirectory: () => fsyncSync(dir), close: () => closeSync(dir) };
}
