// Verify routine qualification signatures and recheck their ledger immediately before saving.
import { activeKey } from '../effects/keyring.js';
import { signVerifiedPae, type LedgerSigner } from '../effects/keys.js';
import type { EffectLedger } from '../effects/ledger.js';
import { assertSigningState } from '../effects/signing-state.js';
import type { EffectKeyring } from '../effects/types.js';
import { EffectLedgerError } from '../effects/errors.js';
import { HostRegistryError } from '../effects/host-registry/errors.mjs';

export interface QualificationTrustDiagnostic { reasonCode: string; message: string }

/** Only public, typed signing errors may cross the qualification boundary. */
export function qualificationTrustDiagnostic(error: unknown): QualificationTrustDiagnostic | undefined {
  if (error instanceof HostRegistryError) return { reasonCode: error.code, message: error.message };
  if (error instanceof EffectLedgerError && error.code !== 'key-unavailable' && error.reason !== 'host-init-required'
    && (error.code === 'usage' || error.reason?.startsWith('host-') || error.reason && /^[A-Z][A-Z0-9_]+$/.test(error.reason))) {
    return { reasonCode: error.reason ?? error.code, message: error.message };
  }
  return undefined;
}

export function qualificationSigningFailure(error: unknown, recoveryMessage: string) {
  const diagnostic = qualificationTrustDiagnostic(error);
  return { status: 'DISABLED', reason: diagnostic?.message ?? recoveryMessage,
    ...(diagnostic ? { reasonCode: diagnostic.reasonCode } : {}) };
}

export function qualificationTrustRecovery(rejections: Array<{ reason: string; message?: string }>, recoveryMessage: string): string {
  return rejections.find(row => row.reason === 'signature-trust-unavailable' && row.message)?.message ?? recoveryMessage;
}

export function signQualificationPayload(signer: LedgerSigner, keyring: EffectKeyring, type: string, payload: Uint8Array): Promise<string> {
  return signVerifiedPae(signer, type, payload, activeKey(keyring));
}

export async function qualificationSigningCurrent(ledger: EffectLedger, ring: EffectKeyring, signer: LedgerSigner): Promise<boolean> {
  try { await assertSigningState(ledger, ring, signer); return true; }
  catch (error) { if (qualificationTrustDiagnostic(error)) throw error; return false; }
}
