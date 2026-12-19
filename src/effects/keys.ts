import { assertCaptureSigningAllowed } from '../policy/authorization-prepare-context.js';
/**
 * The dedicated Ed25519 ledger signing key and its pluggable providers.
 *
 * The private key lives only inside a `LedgerSigningKey` private field. It has
 * no accessor, and JSON serialization and inspection show the public key only,
 * so it cannot reach records, errors or output by accident.
 *
 * Providers:
 * - `credentialStoreKeyProvider`: the host secret service through the
 *   configurable credential store (`src/auth/credential-store.ts`). This is the
 *   production provider.
 * - `staticKeyProvider`: an in-process key object, for embedding hosts and tests.
 */

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { inspect } from 'node:util';
import { createSecretStore, type CommandRunner, type SecretStore } from '../auth/credential-store.js';
import { signDsseEnvelope } from '../security/signing.js';
import { dssePae } from '../security/artifact-trust.js';
import { EffectLedgerError } from './errors.js';
import { sha256Digest } from './identity.js';

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
export const DEFAULT_LEDGER_KEY_SERVICE = 'effects.aiwg.io';
export const LEDGER_TEST_KEY_ENV = 'AIWG_EFFECT_LEDGER_TEST_KEY';

const keyUnavailable = (message = 'Effect ledger signing key is unavailable') => new EffectLedgerError('key-unavailable', message, 'key-unavailable');

export interface LedgerSigner {
  readonly keyid: string;
  readonly publicKey: string;
  readonly algorithm: 'ed25519';
  readonly interaction: 'none' | 'required';
  readonly maxMessageBytes: number;
  sign(bytes: Uint8Array, options?: { signal?: AbortSignal }): Promise<Uint8Array>;
  dispose(): Promise<void>;
}

export interface LedgerSignerProvider {
  readonly name: string;
  load(options?: { signal?: AbortSignal }): Promise<LedgerSigner>;
  preflight?(): Promise<void>;
}

export type LedgerPublicIdentity = Pick<LedgerSigner, 'keyid' | 'publicKey'>;
export const assertSigningNotAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new EffectLedgerError('key-unavailable', 'Signing was aborted', 'signing-aborted');
};

/** Descriptor data is checked against an independently trusted pin, never a response. */
export function assertSignerIdentity(signer: LedgerSigner, pin: LedgerPublicIdentity): KeyObject {
  try {
    const der = Buffer.from(pin.publicKey, 'base64');
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'der', type: 'spki' }).toString('base64') !== pin.publicKey
      || sha256Digest(der) !== pin.keyid || signer.keyid !== pin.keyid || signer.publicKey !== pin.publicKey
      || signer.algorithm !== 'ed25519' || !['none', 'required'].includes(signer.interaction)
      || !Number.isSafeInteger(signer.maxMessageBytes) || signer.maxMessageBytes < 1) throw new Error();
    return key;
  } catch { throw keyUnavailable('Signing descriptor does not match the trusted Ed25519 key'); }
}

/** Copy before suspension, dispatch once, and verify pure Ed25519 before publication. */
export async function signVerifiedBytes(signer: LedgerSigner, input: Uint8Array, pin: LedgerPublicIdentity,
  options: { signal?: AbortSignal } = {}): Promise<string> {
  assertCaptureSigningAllowed();
  const bytes = Buffer.from(input);
  const signal = options.signal;
  const key = assertSignerIdentity(signer, pin);
  assertSigningNotAborted(signal);
  if (bytes.length > signer.maxMessageBytes) throw keyUnavailable('Signing message exceeds the signer limit');
  // The adapter gets its own copy: even a mutating adapter cannot change the verification input.
  const signature = Buffer.from(await signer.sign(Buffer.from(bytes), { signal }));
  assertSigningNotAborted(signal);
  if (signature.length !== 64 || !verify(null, bytes, key, signature)) {
    throw new EffectLedgerError('integrity', 'Signer returned an invalid Ed25519 signature', 'signer-signature-invalid');
  }
  return signature.toString('base64');
}

export function signVerifiedPae(signer: LedgerSigner, purpose: string, input: Uint8Array, pin: LedgerPublicIdentity,
  options: { signal?: AbortSignal } = {}): Promise<string> {
  const payload = Buffer.from(input);
  if (typeof purpose !== 'string' || !purpose.length || /[\x00-\x1f\x7f]/.test(purpose)) return Promise.reject(keyUnavailable('Signing purpose is invalid'));
  return signVerifiedBytes(signer, dssePae(purpose, payload), pin, options);
}

export class LedgerSigningKey implements LedgerSigner {
  readonly algorithm = 'ed25519' as const;
  readonly interaction = 'none' as const;
  readonly maxMessageBytes = Number.MAX_SAFE_INTEGER;
  readonly keyid: string;
  /** Standard base64 of the DER SubjectPublicKeyInfo. */
  readonly publicKey: string;
  readonly #privateKey: KeyObject;

  constructor(privateKey: KeyObject) {
    if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519') throw keyUnavailable('Effect ledger signing key must be an Ed25519 private key');
    this.#privateKey = privateKey;
    const der = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }) as Buffer;
    this.publicKey = der.toString('base64');
    this.keyid = sha256Digest(der);
  }

  /** Signature (standard padded base64) over the DSSE PAE of `payloadType` and `payload`. */
  signPae(payloadType: string, payload: Uint8Array): string {
    assertCaptureSigningAllowed();
    const envelope = signDsseEnvelope(payloadType, payload, this.#privateKey);
    return envelope.signatures[0].sig;
  }

  async sign(input: Uint8Array, options: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
    assertCaptureSigningAllowed();
    const bytes = Buffer.from(input);
    assertSigningNotAborted(options.signal);
    return sign(null, bytes, this.#privateKey);
  }
  // Software handles own no external session; cached concrete embedding keys remain reusable.
  async dispose(): Promise<void> {}

  toJSON(): { keyid: string; publicKey: string } { return { keyid: this.keyid, publicKey: this.publicKey }; }
  [inspect.custom](): string { return `LedgerSigningKey(${this.keyid})`; }
}

export interface LedgerKeyProvider {
  /** A non-secret label for diagnostics. */
  readonly name: string;
  load(options?: { signal?: AbortSignal }): Promise<LedgerSigningKey>;
  /** Public host registration check before any persistent signing side effect. */
  preflight?(): Promise<void>;
}

/** Parse a PKCS#8 PEM, base64 PKCS#8 DER, or 32-byte hex seed into an Ed25519 key. */
export function parseLedgerPrivateKey(secret: string): KeyObject {
  const value = secret.trim();
  try {
    if (value.includes('-----BEGIN')) return createPrivateKey(value);
    if (/^[a-f0-9]{64}$/i.test(value)) {
      return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(value, 'hex')]), format: 'der', type: 'pkcs8' });
    }
    return createPrivateKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'pkcs8' });
  } catch {
    throw keyUnavailable('Effect ledger signing key material is not a valid Ed25519 private key');
  }
}

/** Generate a fresh Ed25519 ledger key, serialized as base64 PKCS#8 DER for a secret store. */
export function generateLedgerKeySecret(): string {
  const { privateKey } = generateKeyPairSync('ed25519');
  return (privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64');
}

export function staticKeyProvider(privateKey: KeyObject | string, name = 'static'): LedgerKeyProvider {
  const key = new LedgerSigningKey(typeof privateKey === 'string' ? parseLedgerPrivateKey(privateKey) : privateKey);
  return { name, load: async (options = {}) => { assertSigningNotAborted(options.signal); return key; } };
}

export interface CredentialStoreKeyProviderOptions {
  /** Secret-store account naming this ledger key, for example `ledger/<tenant>/<project>`. */
  account: string;
  /** Secret-store service. Defaults to `effects.aiwg.io`, distinct from the release credential. */
  service?: string;
  /** Generate and store a new key when none exists. Off by default. */
  provisionIfMissing?: boolean;
  platform?: NodeJS.Platform;
  runner?: CommandRunner;
  /** Explicit mode-0600 file fallback. */
  useFile?: boolean;
  allowFile?: boolean;
  pathname?: string;
  /** Inject a store directly (tests, embedding hosts). */
  store?: SecretStore;
  /** Ledger this key signs for, named in the `keys init` hint. */
  subsystem?: string;
}

/**
 * Name the configured key store and what to fix. Only the store kind, the configured file path and a
 * system error code are shown, never the underlying error text, which a store could build from its input.
 */
export function keyStoreError(store: Pick<SecretStore, 'metadata'>, problem: 'read' | 'store' | 'missing', cause?: unknown, subsystem?: string): EffectLedgerError {
  const { provider, location } = store.metadata;
  // `keys init` without --subsystem creates the delivery key, so name the ledger that failed.
  const init = `aiwg effect keys init${subsystem && /^[a-z]+$/.test(subsystem) ? ` --subsystem ${subsystem}` : ''}`;
  if (provider !== 'file') return keyUnavailable(problem === 'missing'
    ? `Effect ledger key is not provisioned in the host secret service; for a new ledger, run ${init}`
    : `Effect ledger key could not be ${problem === 'read' ? 'read from' : 'stored in'} the host secret service`);
  const file = JSON.stringify(location);
  if (problem === 'missing') return keyUnavailable(`Effect ledger key file ${file} does not exist or is empty; restore it, or for a new ledger run ${init}`);
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  const detail = typeof code === 'string' && /^E[A-Z]+$/.test(code) ? ` (${code})` : '';
  return keyUnavailable(problem === 'store' ? `Effect ledger key file ${file} could not be written${detail}`
    : detail ? `Effect ledger key file ${file} could not be read${detail}`
      : `Effect ledger key file ${file} must be a regular file, not a link, that only its owner can access (mode 0600)`);
}

/** The production provider: the host secret service through the configurable credential store. */
export function credentialStoreKeyProvider(options: CredentialStoreKeyProviderOptions): LedgerKeyProvider {
  const service = options.service ?? DEFAULT_LEDGER_KEY_SERVICE;
  let cached: LedgerSigningKey | undefined;
  return {
    name: 'credential-store',
    async load(loadOptions = {}) {
      const signal = loadOptions.signal;
      assertSigningNotAborted(signal);
      if (cached) return cached;
      let store: SecretStore;
      try {
        store = options.store ?? createSecretStore({
          service, account: options.account, platform: options.platform, runner: options.runner,
          useFile: options.useFile, allowFile: options.allowFile, pathname: options.pathname,
        });
      } catch { throw keyUnavailable('Effect ledger key store is unavailable on this host'); }
      let secret: string | null;
      try { secret = await store.loadSecret(); }
      catch (error) { throw keyStoreError(store, 'read', error); }
      assertSigningNotAborted(signal);
      if (!secret) {
        if (!options.provisionIfMissing) throw keyStoreError(store, 'missing', undefined, options.subsystem);
        secret = generateLedgerKeySecret();
        try { await store.saveSecret(secret); }
        catch (error) { throw keyStoreError(store, 'store', error); }
      }
      assertSigningNotAborted(signal);
      cached = new LedgerSigningKey(parseLedgerPrivateKey(secret));
      return cached;
    },
  };
}
