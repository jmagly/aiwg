// Secret-free process-local counters observe actual approval loads and hardware sign dispatches.
import { AsyncLocalStorage } from 'node:async_hooks';
const active = new AsyncLocalStorage<{ approvalLoads: number; tokenSigns: number; failures: string[]; maxOperationMs: number }>();
export function observeHardwareEvent(event: 'approvalLoads' | 'tokenSigns'): void { const counts = active.getStore(); if (counts) counts[event]++; }
export function observeHardwareFailure(code: string): void { active.getStore()?.failures.push(code); }
export function observeHardwareDuration(ms: number): void { const counts = active.getStore(); if (counts) counts.maxOperationMs = Math.max(counts.maxOperationMs, ms); }
export async function observeHardware<T>(run: () => Promise<T>) {
  const counts = { approvalLoads: 0, tokenSigns: 0, failures: [] as string[], maxOperationMs: 0 };
  const value = await active.run(counts, run);
  return { value, counts };
}
