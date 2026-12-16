// Test-only host facade: compiled consumers use synthetic in-memory signing stores.
export * from '../../dist/src/effects/host.js?account-original';
import { effectSession as original } from '../../dist/src/effects/host.js?account-original';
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
    void store.saveSecret(seed);
    stores.set(id, store);
  }
  return stores.get(id);
}
export async function effectSession(project, subsystem, deps = {}) {
  return original(project, subsystem, { keyStore: syntheticKeyStore, ...deps });
}
