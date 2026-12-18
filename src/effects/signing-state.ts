// Check the active public key and keyring preimage at each asynchronous publication boundary.
import { EffectLedgerError, integrityError } from './errors.js';
import { activeKey, assertKeyring, createGenesisKeyring, keyringDigest, keyValidAt } from './keyring.js';
import type { LedgerPublicIdentity } from './keys.js';
import type { EffectLedger } from './ledger.js';
import { readKeyring } from './reader.js';
import { assertEffectSchema } from './schema.js';
import type { LedgerPaths } from './store.js';
import type { EffectKeyring } from './types.js';
import { publishExclusive } from '../storage/protected-files.js';
import { requiresHostAcceptance } from './host-registry/host-acceptance.js';
import { readPublicHostContext } from '../security/trust-host-read.mjs';

export function signingHostDigest(ledger: EffectLedger): string | null {
  return requiresHostAcceptance(ledger) ? readPublicHostContext(ledger.projectDir, true)!.digest : null;
}

export function assertSigningKeyActive(ring: EffectKeyring, key: LedgerPublicIdentity, at: string): void {
  const active = activeKey(ring);
  if (active.keyid !== key.keyid || active.publicKey !== key.publicKey || !keyValidAt(active, at)) {
    throw new EffectLedgerError('key-unavailable', 'The loaded signing key is not the active ledger key at this time', 'key-not-active');
  }
}

export async function ensureKeyring(ledger: EffectLedger, paths: LedgerPaths, key: LedgerPublicIdentity, at: string): Promise<EffectKeyring> {
  let stored = await readKeyring(paths);
  if (stored === null) {
    const genesis = createGenesisKeyring(ledger.scope, key, at);
    assertEffectSchema('keyring', genesis);
    await publishExclusive(paths.root, paths.keyring, `${JSON.stringify(genesis, null, 2)}\n`, 'keyring');
    stored = await readKeyring(paths);
  }
  assertKeyring(stored, ledger.scope);
  return stored;
}

export async function requireKeyring(ledger: EffectLedger): Promise<EffectKeyring> {
  const ring = await readKeyring(ledger.paths());
  if (ring === null) throw new EffectLedgerError('usage', 'Explicit keys init is required before signing ledger records', 'host-init-required');
  assertKeyring(ring, ledger.scope);
  return ring;
}

export async function assertSigningState(ledger: EffectLedger, expected: EffectKeyring, key: LedgerPublicIdentity): Promise<void> {
  await ledger.signingPreflight();
  const current = await readKeyring(ledger.paths());
  assertKeyring(current, ledger.scope);
  if (keyringDigest(current) !== keyringDigest(expected)) throw integrityError('signing-keyring-changed', 'Keyring changed while signing; the result was discarded');
  assertSigningKeyActive(current, key, ledger.now());
}
