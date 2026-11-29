// Shared generation-fenced owner leases for configuration and memory stores.
export interface OwnerLease {
  path: string;
  generation: string;
  assertOwned(): void;
  release(keepBlocked?: boolean): Promise<void>;
}
export class OwnerLockContentionError extends Error {}
export function acquireOwnerLock(path: string, block?: boolean, proposalDigest?: string): Promise<OwnerLease>;
export function reclaimOwnerLock(path: string, block?: boolean): Promise<OwnerLease>;
