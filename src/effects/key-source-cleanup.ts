// Carry persistence facts through signer wrappers without retaining signing handles.
import { EffectLedgerError } from './errors.js';
const recorded = new WeakSet<object>();
const parents = new WeakMap<object, object>();
export function linkSourcePersistence(wrapper: object, source: object) { parents.set(wrapper, source); }
export function markSourceRecorded(handle: object): void {
  recorded.add(handle);
  const source = parents.get(handle); if (source) markSourceRecorded(source);
}
export const sourceWasRecorded = (handle: object) => recorded.has(handle);
export interface SourceCleanupReport { recorded: boolean; cleanup: 'complete' | 'failed'; reason: 'source-cleanup-failed' | null }
export class SourceCleanupError extends EffectLedgerError {
  readonly cleanup = 'failed' as const;
  constructor(readonly recorded: boolean, primary?: EffectLedgerError) {
    super(primary?.code ?? 'key-unavailable', recorded ? 'Signing source cleanup failed; recorded effects remain saved. Do not retry signing.'
      : 'Signing source cleanup failed before a recorded effect was confirmed.', primary?.reason ?? 'source-cleanup-failed');
  }
  override toJSON() { return { ...super.toJSON(), recorded: this.recorded, cleanup: this.cleanup }; }
}
