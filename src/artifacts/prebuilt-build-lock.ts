import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { hostname } from 'node:os';

export interface DirectoryLockOptions {
  timeoutMs?: number;
  pollMs?: number;
  signal?: AbortSignal;
  /** Reclaim dead local owners and abandoned, unpublished locks. */
  reclaimDeadOwner?: boolean;
}

/** The owner wire format is shared by every directory-lock recovery reader. */
export function parseDirectoryLockOwner(token: string): { pid: number; host: string } | null {
  const match = /^([1-9][0-9]*):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([^:\s]+)$/.exec(token);
  if (!match || !Number.isSafeInteger(Number(match[1]))) return null;
  return { pid: Number(match[1]), host: match[3]! };
}

export class DirectoryLockContentionError extends Error {}

/**
 * Acquire a cross-process directory lock and return an ownership-safe release.
 *
 * Package builds fail after a bounded wait. Maintenance can opt into recovery
 * of owners proven dead on the same host; healthy or unknown owners are retained.
 */
export async function acquireDirectoryLock(
  lockPath: string,
  options: DirectoryLockOptions = {},
): Promise<() => Promise<void>> {
  const timeoutMs = options.timeoutMs ?? 180_000;
  const pollMs = options.pollMs ?? 100;
  const deadline = Date.now() + timeoutMs;
  const token = `${process.pid}:${randomUUID()}:${hostname()}`;
  const ownerPath = path.join(lockPath, 'owner');

  options.signal?.throwIfAborted();
  await mkdir(path.dirname(lockPath), { recursive: true });
  while (true) {
    options.signal?.throwIfAborted();
    try {
      await mkdir(lockPath);
      try {
        // A paused creator must never overwrite a replacement lease.
        await writeFile(ownerPath, `${token}\n`, { mode: 0o600, flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await rmdir(lockPath).catch(() => {});
        throw error;
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (options.reclaimDeadOwner && await reclaimDeadLock(lockPath)) continue;
      if (Date.now() >= deadline) {
        throw new DirectoryLockContentionError(`timed out waiting for build lock: ${lockPath}`);
      }
      await sleep(Math.min(pollMs, deadline - Date.now()), undefined, { signal: options.signal });
    }
  }

  return async () => {
    try {
      if ((await readFile(ownerPath, 'utf8')).trim() !== token) return;
    } catch {
      return;
    }
    await rm(lockPath, { recursive: true, force: true });
  };
}

const OWNER_GRACE_MS = 2_000;

/** A missing or empty owner can also mean a writer is still publishing its token. */
async function staleOwner(lockPath: string): Promise<string | undefined> {
  try {
    const dir = await lstat(lockPath);
    if (!dir.isDirectory()) return;
    const file = path.join(lockPath, 'owner');
    let token: string | undefined;
    try {
      if (!(await lstat(file)).isFile()) return;
      token = (await readFile(file, 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    }
    if (!token) {
      if (Date.now() - dir.mtimeMs >= OWNER_GRACE_MS) return `${token === undefined ? 'missing' : 'empty'}:${dir.dev}:${dir.ino}:${dir.mtimeMs}`;
      return;
    }
    const owner = parseDirectoryLockOwner(token);
    if (!owner || owner.host !== hostname()) return;
    try { process.kill(owner.pid, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return token; }
  } catch { /* Disappeared or unverifiable. */ }
  return undefined;
}

/** Serialize stale-owner recovery so two waiters cannot remove a new lease. */
async function reclaimDeadLock(lockPath: string): Promise<boolean> {
  const owner = await staleOwner(lockPath);
  if (!owner) return false;
  let release: () => Promise<void>;
  try {
    release = await acquireDirectoryLock(`${lockPath}.recovery`, { timeoutMs: 0, reclaimDeadOwner: false });
  } catch (error) {
    if (error instanceof DirectoryLockContentionError) return false;
    throw error;
  }
  try {
    if (await staleOwner(lockPath) !== owner) return false;
    if (!owner.startsWith('missing:')) await rm(path.join(lockPath, 'owner'), { force: true });
    await rmdir(lockPath);
    return true;
  } finally {
    await release();
  }
}
