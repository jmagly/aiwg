// Per-device incarnation leases refuse live owners and recover only proven dead owners.
import { join } from 'node:path';
import { accountPaths } from './host-registry/files.mjs';
import { acquireOwnerLock } from './host-registry/lock.mjs';
import { sha256Digest } from './identity.js';
export type HardwareUnlock = (() => void) & { fd: number; path: string; owned(): boolean; transfer(pid: number): void };
export function acquireHardwareLock(serial: string): HardwareUnlock {
  const paths = accountPaths();
  const path = join(paths.security, `piv-${sha256Digest(serial.replace(/^0+(?=\d)/, '')).slice(7)}.lock`);
  const lease = acquireOwnerLock({ ...paths, lock: path });
  return Object.assign(() => lease.release(), { fd: lease.fd, path, owned: lease.owned, transfer: lease.transfer });
}
