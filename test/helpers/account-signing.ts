// Synthetic in-process signing through the existing injected-store interface; no environment key.
import { initializedEffectLedger } from './initialized-effect-ledger.js';
import { vi } from 'vitest';
import { MemorySecretStore, type SecretStore } from '../../src/auth/credential-store.js';
import * as host from '../../src/effects/host.js';
import { credentialStoreKeyProvider, type LedgerKeyProvider } from '../../src/effects/keys.js';
import { accountContext, type AccountContext } from '../../src/effects/host-registry/account-context.mjs';
// MCP loads compiled policy modules in-process; route their host dependency to the
// same source host seam instead of letting a second module instance read native keys.
vi.mock('../../dist/src/effects/host.js', async () => {
  const source = await import('../../src/effects/host.js');
  return { ...source, effectSession: (...args: Parameters<typeof source.effectSession>) => source.effectSession(...args),
    openLedger: (...args: Parameters<typeof source.openLedger>) => source.openLedger(...args) };
});
const originalSession = host.effectSession;
const originalOpenLedger = host.openLedger;
function fixtureLedger() {
  vi.spyOn(host, 'openLedger').mockImplementation((session, registry) => {
    const ledger = originalOpenLedger(session, registry);
    return session.deps.keyStore ? initializedEffectLedger(ledger) : ledger;
  });
}

export function accountSigningProvider(context?: AccountContext, secret?: string): LedgerKeyProvider {
  const store = new MemorySecretStore();
  return { name: 'synthetic-account', async load() {
    if (!context || !secret) throw Object.assign(new Error('Synthetic account/key required'), { code: 'key-unavailable' });
    accountContext(context);
    await store.saveSecret(secret);
    return credentialStoreKeyProvider({ account: 'synthetic-account', store }).load();
  } };
}
export function accountSigningDeps(secret: string): host.EffectCliDeps {
  // The default unit harness supplied this context directly, independently of HOME/XDG/config.
  const context = accountContext();
  const stores = new Map<string, SecretStore>();
  return { keyStore(role, account) {
    accountContext(context);
    const id = `${role}:${account}`;
    if (!stores.has(id)) {
      const store = new MemorySecretStore();
      let ready: Promise<void> | undefined;
      const initialize = () => ready ??= store.saveSecret(secret);
      stores.set(id, { metadata: store.metadata,
        async loadSecret() { await initialize(); return store.loadSecret(); },
        async saveSecret(value) { await initialize(); await store.saveSecret(value); },
        async deleteSecret() { await initialize(); await store.deleteSecret(); } });
    }
    return stores.get(id)!;
  } };
}
export function installAccountSigning(secret: string) {
  fixtureLedger();
  const deps = accountSigningDeps(secret);
  vi.spyOn(host, 'effectSession').mockImplementation(async (project, subsystem, options = {}) =>
    originalSession(project, subsystem, { ...deps, ...options }));
}
// Negative environment propagation fixtures retain the exact forbidden name, never a key value.
export const rejectedSigningEnvironmentName = ['AIWG', 'EFFECT', 'LEDGER', 'TEST', 'KEY'].join('_');

// Module-reset tests explicitly reinstall their temporary signing seam on the fresh host module.
export async function installReloadedAccountSigning(secret: string) {
  const fresh = await import('../../src/effects/host.js');
  const original = fresh.effectSession, open = fresh.openLedger;
  vi.spyOn(fresh, 'openLedger').mockImplementation((session, registry) => initializedEffectLedger(open(session, registry)));
  const deps = accountSigningDeps(secret);
  vi.spyOn(fresh, 'effectSession').mockImplementation((project, subsystem, options = {}) => original(project, subsystem, { ...deps, ...options }));
}

const projectSigning = new Map<string, host.EffectCliDeps>();
export function installProjectAccountSigning(project: string, deps: host.EffectCliDeps) {
  fixtureLedger();
  projectSigning.set(project, deps);
  vi.spyOn(host, 'effectSession').mockImplementation((directory, subsystem, options = {}) =>
    originalSession(directory, subsystem, { ...projectSigning.get(directory), ...options }));
}
