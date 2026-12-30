// Publish only exact receipt files written by this launch's host audit operation.
import { constants, fstatSync, readSync, writeSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { withWrittenFileObserver } from '../storage/written-files.js';

const maxBytes = 1048576;
const launches = new Map<string, { dev: number; ino: number; size: number; seen: Set<string> }>();

// Keep the check and append together across concurrent hook callbacks. The
// bounded manifest restores the index after eviction or a host restart.
function recordOnce(path: string, fd: number, filename: string): boolean {
  const { dev, ino, size } = fstatSync(fd);
  if (size > maxBytes) throw new Error('Role scope record bytes limit exceeded');
  let launch = launches.get(path);
  if (!launch || launch.dev !== dev || launch.ino !== ino || launch.size !== size) {
    const bytes = Buffer.alloc(size);
    if (size && (readSync(fd, bytes, 0, size, 0) !== size || bytes.at(-1) !== 10)) throw new Error('Invalid role scope record file');
    const seen = new Set<string>();
    for (const line of bytes.toString('utf8').split('\n')) if (line) seen.add(JSON.parse(line));
    launch = { dev, ino, size, seen };
    launches.set(path, launch);
    if (launches.size > 32) launches.delete(launches.keys().next().value!);
  }
  if (launch.seen.has(filename)) return false;
  if (launch.seen.size >= 8192) throw new Error('Role scope record file count limit exceeded');
  const line = Buffer.from(JSON.stringify(filename) + '\n');
  if (size + line.length > maxBytes) throw new Error('Role scope record bytes limit exceeded');
  if (writeSync(fd, line) !== line.length) throw new Error('Incomplete role scope record');
  launch.size += line.length;
  launch.seen.add(filename);
  return true;
}

export async function withRoleScopeRecords<T>(finalPath: string | undefined, work: () => Promise<T>): Promise<T> {
  if (!finalPath) return work();
  const path = `${finalPath}.scope-records.jsonl`;
  let handle;
  try { handle = await open(path, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return work(); throw error; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || (stat.mode & 0o077)) throw new Error('Unsafe role scope record file');
    return await withWrittenFileObserver(async filename => {
      if (filename.endsWith('.pending')) return;
      const canonical = join(await realpath(dirname(filename)), basename(filename));
      if (recordOnce(path, handle!.fd, canonical)) await handle!.sync();
    }, work);
  } finally { await handle.close(); }
}
