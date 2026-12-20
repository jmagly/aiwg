// Same-kind exported-source factory adjacent to existing ledger key providers.
import { createPrivateKey } from 'node:crypto';
import { LedgerSigningKey, type LedgerSigner, type LedgerSignerProvider } from './keys.js';
import type { HostProvider } from './host-registry/schema-types.js';
import { EffectLedgerError } from './errors.js';
import { assertTransitEnvironment } from './transit-signer.js';
import { sourceFailure } from './key-source-errors.js';
import { SourceLifetime } from './key-source-lifetime.js';
import { readKvSource, type KvInputs } from './key-source-kv.js';
import { readManagerSource, type ManagerInputs } from './key-source-managers.js';
import { readTpmSource, type TpmInputs } from './key-source-tpm.js';
import { SourceCleanupError, sourceWasRecorded } from './key-source-cleanup.js';
export type ExportedSource = Extract<HostProvider, { kind: 'vault-kv-v2' | 'tpm-credential' | 'onepassword' | 'bitwarden' }>;
export const isExportedSource = (p: HostProvider): p is ExportedSource => ['vault-kv-v2', 'tpm-credential', 'onepassword', 'bitwarden'].includes(p.kind);
export function sourceCapabilities(provider: HostProvider) {
  return Object.freeze({ read: isExportedSource(provider) || provider.kind === 'keychain' || provider.kind === 'file',
    provision: provider.kind === 'file' && provider.access === 'managed',
    rotate: false, audit: provider.interaction === 'none' && !(provider.kind === 'onepassword' && provider.session.mode === 'desktop') });
}
export function assertSourceMutation(provider: HostProvider, action: 'provision' | 'rotate'): void {
  if (!sourceCapabilities(provider)[action]) throw sourceFailure('read-only');
}
export async function assertRegisteredSourceMutation(session: import('./host.js').Session, action: 'provision' | 'rotate') {
  const { selectedProvider } = await import('./host-registry/selection.js');
  assertSourceMutation((await selectedProvider(session, true)).provider, action);
}
export function parseExportedKey(bytes: Buffer, pin: string): LedgerSigningKey {
  let der: Buffer | undefined;
  try {
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r?\n$/, '');
    if (!/^[A-Za-z0-9+/]{64}$/.test(value)) throw sourceFailure('malformed');
    der = Buffer.from(value, 'base64');
    if (der.length !== 48 || der.toString('base64') !== value || der.subarray(0, 16).toString('hex') !== '302e020100300506032b657004220420') throw sourceFailure('malformed');
    const key = createPrivateKey({ key: der, type: 'pkcs8', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519' || !key.export({ type: 'pkcs8', format: 'der' }).equals(der)) throw sourceFailure('malformed');
    const handle = new LedgerSigningKey(key);
    if (handle.publicKey !== pin) throw sourceFailure('key-pin-mismatch');
    return handle;
  } catch (error) { throw error instanceof EffectLedgerError ? error : sourceFailure('malformed'); }
  finally { der?.fill(0); bytes.fill(0); }
}
export interface KeySourceInputs extends KvInputs, ManagerInputs, TpmInputs {
  env?: NodeJS.ProcessEnv;
  /** Public qualification must run before CA, native inputs, helpers or private files. */
  qualify(provider: ExportedSource): Promise<void>;
  totalMs?: number;
  readMs?: number;
}
export function keySourceProvider(record: ExportedSource, io: KeySourceInputs): LedgerSignerProvider {
  const provider = structuredClone(record);
  const preflight = async () => {
    if (['vault-kv-v2', 'onepassword', 'bitwarden'].includes(provider.kind)) assertTransitEnvironment(io.env);
    await io.preflight(); await io.qualify(provider);
    if (provider.kind === 'onepassword' && provider.session.mode === 'desktop') throw sourceFailure('unsupported-profile');
  };
  return { name: provider.kind, preflight, async load({ signal } = {}) {
    const life = new SourceLifetime(signal, io.totalMs, io.readMs);
    let key: LedgerSigningKey | undefined;
    let failure: EffectLedgerError | undefined;
    let cleanup = async () => {};
    let disposed: Promise<void> | undefined;
    let handle: LedgerSigner | undefined;
    const pending = new Set<Promise<Buffer>>();
    const dispose = () => {
      const closing = disposed ??= Promise.resolve().then(async () => {
      key = undefined; life.controller.abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const results = await Promise.race([Promise.allSettled([cleanup(), ...pending]), new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), 2000);
        })]);
        if (!results || results[0].status === 'rejected') {
          io.notice?.('source-cleanup-failed'); throw new SourceCleanupError(!!handle && sourceWasRecorded(handle));
        }
      } finally { clearTimeout(timer); life.close(); }
      });
      return closing.catch(() => { throw new SourceCleanupError(!!handle && sourceWasRecorded(handle), failure); });
    };
    life.controller.signal.addEventListener('abort', () => { key = undefined; void dispose().catch(() => {}); }, { once: true });
    try {
      await life.run(preflight);
      let bytes: Buffer;
      const checkedIo = { ...io, preflight, run: (command: import('./key-source-process.js').SourceCommand) => {
        const work = io.run(command); pending.add(work);
        void work.then(bytes => { if (life.controller.signal.aborted) bytes.fill(0); }, () => {}).finally(() => pending.delete(work));
        return work;
      } };
      if (provider.kind === 'vault-kv-v2') {
        const result = await readKvSource(provider, checkedIo, life); bytes = result.bytes; cleanup = result.cleanup;
      } else if (provider.kind === 'onepassword' || provider.kind === 'bitwarden') bytes = await readManagerSource(provider, checkedIo, life);
      else bytes = await readTpmSource(provider, checkedIo, life);
      key = parseExportedKey(bytes, provider.publicSpkiDer);
      await life.run(preflight);
      const identity = { keyid: key.keyid, publicKey: key.publicKey };
      handle = { ...identity, algorithm: 'ed25519', interaction: 'none', maxMessageBytes: Number.MAX_SAFE_INTEGER, dispose,
        async sign(input, options = {}) {
          const copy = Buffer.from(input);
          try {
            life.check(); if (options.signal?.aborted) throw sourceFailure('cancelled');
            await life.run(preflight, false, life.end - Math.min(2000, (io.totalMs ?? 60_000) / 4)); life.check();
            if (!key) throw sourceFailure('cancelled');
            const signature = await key.sign(copy, options);
            life.check(); await life.run(preflight, false, life.end - Math.min(2000, (io.totalMs ?? 60_000) / 4)); life.check();
            return signature;
          } catch (error) {
            failure = error instanceof EffectLedgerError ? error : sourceFailure('configuration');
            await dispose(); throw failure;
          }
          finally { copy.fill(0); }
        } } satisfies LedgerSigner;
      return handle;
    } catch (error) {
      failure = error instanceof EffectLedgerError ? error : sourceFailure('configuration');
      await dispose(); throw failure;
    }
  } };
}
