// Serialize memory transactions with the existing generation-fenced owner protocol.
import fs from 'node:fs/promises';
// Plugins carry the shared runtime locally; source and npm installs use the
// source/build owners respectively, as other addon runtime adapters do.
let runtime;
for (const relative of [
  './owner-lock.mjs',
  '../../../../../src/utils/owner-lock.mjs',
  '../../../../../dist/src/utils/owner-lock.mjs',
]) {
  const candidate = new URL(relative, import.meta.url);
  try { await fs.access(candidate); } catch (error) {
    if (error?.code === 'ENOENT') continue;
    throw error;
  }
  runtime = await import(candidate.href);
  break;
}
if (!runtime) throw new Error('line-memory owner-lock runtime is unavailable');
const { acquireOwnerLock, reclaimOwnerLock, OwnerLockContentionError } = runtime;

export async function acquireMemoryLock(lockPath, timeoutMs = 30_000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    try {
      return await acquireOwnerLock(lockPath);
    } catch (error) {
      if (!(error instanceof OwnerLockContentionError)) throw error;
    }
    try {
      return await reclaimOwnerLock(lockPath, false);
    } catch (error) {
      if (error?.code === 'EINVAL' || error?.code === 'UNKNOWN') {
        // Older releases used a PID file. Never unlink a shared legacy pathname:
        // its owner can change between observing death and removing that name.
        // Let a live legacy writer release it; abandoned files time out visibly.
        const legacy = await fs.lstat(lockPath).catch(error => {
          if (error?.code !== 'ENOENT') throw error;
        });
        if (legacy && !legacy.isFile()) throw error;
        if (legacy) await fs.readFile(lockPath, 'utf8').catch(error => {
          if (error?.code !== 'ENOENT') throw error;
        });
      } else if (!(error instanceof OwnerLockContentionError)
        && !error?.message?.startsWith('No interrupted apply; nothing to recover')) {
        throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`line-memory: timed out waiting for the project memory lock (${lockPath}); retry after the current writer finishes or inspect the lock owner before recovery`);
}
