// The receipt builder samples issuance once; only its trusted scope can pin the signed intent clock.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { EffectLedger } from './ledger.js';
const issuance = new AsyncLocalStorage<{ ledger: EffectLedger; at: string }>();
export function receiptRecordedAt(ledger: EffectLedger): string | undefined {
  const active = issuance.getStore();
  if (active?.ledger !== ledger) return undefined;
  const elapsed = Date.parse(ledger.now()) - Date.parse(active.at);
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > 120_000) throw new Error('RECEIPT_ISSUANCE_CLOCK_INVALID');
  return active.at;
}
export async function withReceiptIssuance<T>(ledger: EffectLedger, build: (at: string) => Promise<T>): Promise<T> {
  const at = ledger.now(); return issuance.run({ ledger, at }, () => build(at));
}

const recordTimes = new WeakMap<EffectLedger, number>();
export function assertRecordClock(ledger: EffectLedger, recordedAt: string, previousAt?: string): void {
  const delta = Date.parse(ledger.now()) - Date.parse(recordedAt);
  const sample = Date.parse(recordedAt);
  if (!Number.isFinite(delta) || delta < 0 || delta > 120_000 || sample < Math.max(recordTimes.get(ledger) ?? -Infinity, previousAt ? Date.parse(previousAt) : -Infinity)) throw new Error('signing-clock-invalid');
  recordTimes.set(ledger, sample);
}
