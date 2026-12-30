import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readdir, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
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
  const temporary = `${lockPath}.${randomUUID()}.tmp`;

  options.signal?.throwIfAborted();
  await mkdir(path.dirname(lockPath), { recursive: true });
  while (true) {
    options.signal?.throwIfAborted();
    try {
      await mkdir(lockPath);
      try {
        // Stage outside the directory so a crash cannot block ownerless rmdir.
        // link publishes complete bytes without replacing a newer lease.
        try {
          await writeFile(temporary, `${token}\n`, { mode: 0o600, flag: 'wx' });
          await link(temporary, ownerPath);
        } finally { await rm(temporary, { force: true }); }
        if (await readFile(ownerPath, 'utf8') !== `${token}\n`) {
          throw new DirectoryLockContentionError(`Lost build lock during publication: ${lockPath}`);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new DirectoryLockContentionError(`Lost build lock during publication: ${lockPath}`);
        }
        if (!(error instanceof DirectoryLockContentionError) && (error as NodeJS.ErrnoException).code !== 'EEXIST') {
          await rmdir(lockPath).catch(() => {});
        }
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
    await unlink(ownerPath);
    await removeEmptyLock(lockPath);
  };
}

const OWNER_GRACE_MS = 2_000;

/** Bind a missing-owner observation to this particular directory. */
export function abandonedDirectory(dir: { mtimeMs: number; dev: number; ino: number }): string | undefined {
  return Date.now() - dir.mtimeMs >= OWNER_GRACE_MS ? `missing:${dir.dev}:${dir.ino}:${dir.mtimeMs}` : undefined;
}

function deadLocalOwner(token: string): boolean {
  const owner = parseDirectoryLockOwner(token);
  if (!owner || owner.host !== hostname()) return false;
  try { process.kill(owner.pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
  return false;
}

async function staleOwner(lockPath: string): Promise<string | undefined> {
  try {
    const dir = await lstat(lockPath);
    if (!dir.isDirectory()) return;
    const file = path.join(lockPath, 'owner');
    try {
      if (!(await lstat(file)).isFile()) return;
      const token = (await readFile(file, 'utf8')).trim();
      if (deadLocalOwner(token)) return token;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return abandonedDirectory(dir);
    }
  } catch { /* Disappeared or unverifiable. */ }
  return undefined;
}

/** A delayed publisher may have won the race. Never unlink its new owner. */
export async function removeEmptyLock(lockPath: string): Promise<boolean> {
  try { await rmdir(lockPath); return true; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTEMPTY') return false;
    throw error;
  }
}

async function removeStaleLock(lockPath: string, owner: string): Promise<boolean> {
  if (await staleOwner(lockPath) !== owner) return false;
  if (!owner.startsWith('missing:')) await unlink(path.join(lockPath, 'owner'));
  return removeEmptyLock(lockPath);
}

/** Recover the guard itself in place, with at most one retry and no nested guard. */
export async function acquireRecoveryGuard(guard: string): Promise<() => Promise<void>> {
  const acquire = () => acquireDirectoryLock(guard, { timeoutMs: 0 });
  try { return await acquire(); }
  catch (error) {
    if (!(error instanceof DirectoryLockContentionError)) throw error;
    const owner = await staleOwner(guard);
    if (!owner) throw error;
    try {
      // A reaper killed before dropping its pin must not strand the guard.
      for (const name of await readdir(guard)) {
        if (name.startsWith('.reap-') && deadLocalOwner(name.slice(6).replace('_', ':').replace('_', ':'))) await rm(path.join(guard, name), { force: true });
      }
      if (owner.startsWith('missing:')) {
        if (!await removeStaleLock(guard, owner)) throw error;
        return acquire();
      }
      // Pin this directory across the comparison and unlink. Concurrent
      // reapers cannot rmdir and replace it while a comparison is outstanding.
      const file = path.join(guard, 'owner');
      const pin = path.join(guard, `.reap-${process.pid}_${randomUUID()}_${hostname()}`);
      await link(file, pin);
      try {
        if (await staleOwner(guard) === owner) {
          try { await unlink(file); }
          catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause; }
        }
      } finally { await rm(pin, { force: true }); }
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
      throw error;
    }
    if (!await removeEmptyLock(guard)) throw error;
    return acquire();
  }
}

/** Serialize stale-owner recovery so two waiters cannot remove a new lease. */
async function reclaimDeadLock(lockPath: string): Promise<boolean> {
  const owner = await staleOwner(lockPath);
  if (!owner) return false;
  let release: () => Promise<void>;
  try { release = await acquireRecoveryGuard(`${lockPath}.recovery`); }
  catch (error) {
    if (error instanceof DirectoryLockContentionError) return false;
    throw error;
  }
  try { return await removeStaleLock(lockPath, owner); }
  finally { await release(); }
}
