// Fixed, locator-free failures shared by exported signing sources.
import { EffectLedgerError } from './errors.js';
export type SourceReason = 'configuration' | 'qualification-required' | 'manager-refused' | 'denied' | 'missing'
  | 'unreachable' | 'vault-unavailable' | 'tls-refused' | 'timed-out' | 'cancelled' | 'malformed' | 'oversized'
  | 'key-pin-mismatch' | 'read-only' | 'tool-unavailable' | 'tool-changed' | 'unseal-failed' | 'unsupported-profile';
export function sourceFailure(reason: SourceReason): EffectLedgerError {
  return new EffectLedgerError(['key-pin-mismatch', 'malformed', 'tool-changed'].includes(reason) ? 'integrity'
    : ['configuration', 'qualification-required', 'read-only', 'unsupported-profile'].includes(reason) ? 'usage' : 'key-unavailable',
  `Signing source: ${reason}. Inspect the registered source with aiwg effect keys inspect.`, `source-${reason}`);
}
export function sourceResultReason(error: unknown): string | undefined {
  return error instanceof EffectLedgerError && /^source-[a-z-]+$/.test(error.reason ?? '')
    ? error.reason!.toUpperCase().replaceAll('-', '_') : undefined;
}
