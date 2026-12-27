// Typed internal lock callback; runtime ownership checks stay inside the registry library.
import type { AccountRegistryPaths } from './files.mjs';
export function withRegistryLock<T>(paths: AccountRegistryPaths, callback: (assertOwned: () => void, held: { path: string; dev: string; inode: string }) => T | Promise<T>): Promise<T>;

export function acquireOwnerLock(paths: AccountRegistryPaths): { fd: number; owned(): boolean; transfer(pid: number): void; release(): void };
