import type { AccountContext } from './account-context.mjs';
import type { HostJournal, HostRegistry } from './schema-types.js';
export interface TransactionOwners {
  /** Already-consumed receipt/foreground authorization, old authority/time and frozen preimages only. */
  recheck: (journal?: HostJournal, committed?: boolean) => Promise<void>;
  detachedPublication?: {
    withLock: (publish: () => void) => void;
    recheck: () => void;
  };
  /** Lock order: registry (held by library), trust, sorted publication. Never sign inside this callback. */
  withProjectLocks: <T>(callback: () => Promise<T>) => Promise<T>;
  env?: NodeJS.ProcessEnv;
  accountContext?: AccountContext;
}
export function writeRegistryTransaction(options: TransactionOwners & {
  registry: HostRegistry; journal: HostJournal;
  snapshotFiles: (privateAttemptDirectory: string) => Promise<void>;
}): Promise<{ digest: string; revision: number }>;
export function resumeRegistryTransaction(options: TransactionOwners & {
  id: string; restoreBeforeCommit?: boolean;
}): Promise<{ committed: boolean }>;
