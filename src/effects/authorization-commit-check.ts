// Carry native capture drift checks through the existing generic writer without serializing authority.
import { AsyncLocalStorage } from 'node:async_hooks';
const current = new AsyncLocalStorage<{ check: () => Promise<unknown>; now: () => void }>();
export const withGrantCommitCheck = <T>(check: () => Promise<unknown>, now: () => void, run: () => Promise<T>) => current.run({ check, now }, run);
export function recheckGrantCommitNow(): void { current.getStore()?.now(); }
export async function recheckGrantCommit(): Promise<void> { await current.getStore()?.check(); }
