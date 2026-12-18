// Existing synthetic fixtures explicitly initialize their ledger before the first signing operation.
import { initLedgerKeyring, readLedgerKeyring, type EffectLedger } from '../../src/effects/ledger.js';
export function initializedEffectLedger(ledger: EffectLedger): EffectLedger {
  const signer = ledger.signer.bind(ledger);
  ledger.signerIdentity = async () => {
    const key = await signer();
    try { return { keyid: key.keyid, publicKey: key.publicKey }; } finally { await key.dispose(); }
  };
  let preparing = false;
  ledger.signer = async () => {
    if (!preparing && !await readLedgerKeyring(ledger)) {
      preparing = true;
      try { await initLedgerKeyring(ledger); } finally { preparing = false; }
    }
    return signer();
  };
  return ledger;
}
