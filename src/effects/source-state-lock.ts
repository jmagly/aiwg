// Reuse generation-fenced owner leases so a crashed Bitwarden reader cannot block later reads.
import { acquireOwnerLock, reclaimOwnerLock, OwnerLockContentionError, type OwnerLease } from '../utils/owner-lock.mjs';
import { sourceFailure } from './key-source-errors.js';
export async function withSourceStateLock<T>(path: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  let lease: OwnerLease | undefined;
  while (!lease) {
    if (signal.aborted) throw sourceFailure('cancelled');
    try { lease = await acquireOwnerLock(path); }
    catch (error) {
      if (!(error instanceof OwnerLockContentionError)) throw sourceFailure('manager-refused');
      try { lease = await reclaimOwnerLock(path, false); }
      catch (error) {
        if (!(error instanceof OwnerLockContentionError)) throw sourceFailure('manager-refused');
        await new Promise<void>(resolve => { setTimeout(resolve, 10); });
      }
    }
  }
  try {
    if (signal.aborted) throw sourceFailure('cancelled');
    lease.assertOwned(); return await work();
  } finally { await lease.release(); }
}
