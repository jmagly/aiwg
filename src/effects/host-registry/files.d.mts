import type { AccountContext } from './account-context.mjs';
export interface AccountRegistryPaths {
  account: { uid: number; homedir: string };
  context: AccountContext;
  security: string;
  registry: string;
  journal: string;
  lock: string;
}
export function accountPaths(context?: AccountContext): AccountRegistryPaths;
export function assertAccount(context?: AccountContext): AccountRegistryPaths;
export function digest(bytes: Uint8Array): string;
export function checkedAncestors(path: string, uid: number, privateDirectory?: string, allowRootSticky?: boolean): () => void;
export function checkedPolicyFile(path: string, uid: number): Buffer;
export function checkedFile(path: string, uid: number, maxBytes?: number, writable?: boolean): Buffer;
export function atomicPublish(path: string, bytes: Uint8Array, uid: number, privateParent?: boolean, beforeRename?: () => void): void;
export function fsyncDirectory(path: string): void;
export function missing(error: unknown): boolean;
