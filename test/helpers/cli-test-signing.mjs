// Test-only host facade: compiled consumers use synthetic in-memory signing stores.
export * from '../../dist/src/effects/host.js?account-original';
import { effectSession as original, openLedger as originalLedger } from '../../dist/src/effects/host.js?account-original';
import * as ledgerApi from '../../dist/src/effects/ledger.js';
import { MemorySecretStore } from '../../dist/src/auth/credential-store.js';
const stores = new Map();
let seed;
export function initializeTestSigning(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Synthetic signing seed required');
  seed = value;
}
export function syntheticKeyStore(role, account) {
  if (!seed) throw new Error('Test account launcher was not initialized');
  const id = `${role}:${account}`;
  if (!stores.has(id)) {
    const store = new MemorySecretStore();
    let ready;
    const initialSeed = seed;
    const initialize = () => ready ??= store.saveSecret(initialSeed);
    stores.set(id, { metadata: store.metadata,
      async loadSecret() { await initialize(); return store.loadSecret(); },
      async saveSecret(value) { await initialize(); await store.saveSecret(value); },
      async deleteSecret() { await initialize(); await store.deleteSecret(); } });
  }
  return stores.get(id);
}
export async function effectSession(project, subsystem, deps = {}) {
  return original(project, subsystem, { keyStore: syntheticKeyStore, ...deps });
}
export function initializedFixtureLedger(ledger, api) {
  const signer = ledger.signer.bind(ledger);
  let preparing = false;
  ledger.signer = async () => {
    if (!preparing && !await api.readLedgerKeyring(ledger)) {
      preparing = true;
      try { await api.initLedgerKeyring(ledger); } finally { preparing = false; }
    }
    return signer();
  };
  ledger.signerIdentity = async () => {
    const key = await signer();
    try { return { keyid: key.keyid, publicKey: key.publicKey }; } finally { await key.dispose(); }
  };
  return ledger;
}
export function openLedger(session, registry) { return initializedFixtureLedger(originalLedger(session, registry), ledgerApi); }
