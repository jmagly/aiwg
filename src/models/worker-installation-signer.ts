// Verify routine qualification signatures and recheck their ledger immediately before saving.
import { activeKey } from '../effects/keyring.js';
import { signVerifiedPae, type LedgerSigner } from '../effects/keys.js';
import type { EffectLedger } from '../effects/ledger.js';
import { assertSigningState } from '../effects/signing-state.js';
import type { EffectKeyring } from '../effects/types.js';

export function signQualificationPayload(signer: LedgerSigner, keyring: EffectKeyring, type: string, payload: Uint8Array): Promise<string> {
  return signVerifiedPae(signer, type, payload, activeKey(keyring));
}

export async function qualificationSigningCurrent(ledger: EffectLedger, ring: EffectKeyring, signer: LedgerSigner): Promise<boolean> {
  try { await assertSigningState(ledger, ring, signer); return true; }
  catch { return false; }
}
