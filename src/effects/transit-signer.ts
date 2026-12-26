import { assertCaptureSigningAllowed } from '../policy/authorization-prepare-context.js';
// Built-in OpenBao transit Ed25519 signer: host pin, exact bytes, operation-owned auth.
import { createHash, createPublicKey } from 'node:crypto';
import { OpenBaoTransportError, signingOpenBaoTransport } from '../decision/openbao-transport.js';
import { transitMeasurementProbes, type TransitMeasurementHooks } from './transit-measurement-probes.js';
import { EffectLedgerError } from './errors.js';
// Keep this adapter importable by a standalone protocol wrapper without the ledger/schema graph.
const sha256Digest = (bytes: Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
import type { LedgerSigner, LedgerSignerProvider } from './keys.js';
import type { HostProvider } from './host-registry/schema-types.js';

export type TransitProvider = Extract<HostProvider, { kind: 'transit' }>;
export const TRANSIT_UNSAFE_ENV = Object.freeze(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR']);
export function assertTransitEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  const names = TRANSIT_UNSAFE_ENV.filter(name => Object.hasOwn(env, name) || Object.hasOwn(process.env, name));
  if (names.length) throw new EffectLedgerError('usage', `Unset ${names.join(', ')} for this command.`, 'transit-environment');
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw failure('configuration');
}
export type TransitReason = 'unavailable' | 'denied' | 'unreachable' | 'tls-refused' | 'timeout' | 'cancelled' | 'key-missing'
  | 'version-missing' | 'version-disabled' | 'malformed' | 'integrity' | 'configuration';
const failure = (reason: TransitReason) => new EffectLedgerError(reason === 'integrity' ? 'integrity' : 'key-unavailable',
  reason === 'unavailable' ? 'OpenBao transit unavailable (possibly sealed)' : `OpenBao transit: ${reason}`, `transit-${reason}`);
const safeValue = (v: unknown): v is string => typeof v === 'string' && /^[\x21-\x7e]{1,4096}$/.test(v);
const segment = (v: string) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v) && v !== '.' && v !== '..';
const object = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
function canonicalBase64(value: unknown, size: number): Buffer {
  if (typeof value !== 'string') throw failure('malformed');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== size || bytes.toString('base64') !== value) throw failure('malformed');
  return bytes;
}
function metadataSpki(data: any, version: number): { publicKey: string; latest: number } {
  if (!object(data) || data.type !== 'ed25519' || data.derived !== false || data.supports_signing !== true
    || data.exportable !== false || data.allow_plaintext_backup !== false || !object(data.keys)
    || !Number.isSafeInteger(data.latest_version) || data.latest_version < 1) throw failure('malformed');
  const pinned = data.keys[String(version)];
  if (!pinned || data.latest_version < version) throw failure('version-missing');
  for (const name of ['min_encryption_version', 'min_decryption_version', 'min_available_version']) {
    if (data[name] !== undefined && (!Number.isSafeInteger(data[name]) || data[name] < 0)) throw failure('malformed');
    if (data[name] > version) throw failure('version-disabled');
  }
  if (!object(pinned)) throw failure('malformed');
  if (pinned.disabled === true || pinned.deleted === true) throw failure('version-disabled');
  const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), canonicalBase64(pinned.public_key, 32)]);
  try {
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519' || !key.export({ type: 'spki', format: 'der' }).equals(der)) throw failure('malformed');
  } catch { throw failure('malformed'); }
  return { publicKey: der.toString('base64'), latest: data.latest_version };
}
export interface TransitSignerOptions {
  /** Fixed, non-destructive operator qualification probes; absent for routine signing. */
  measurement?: TransitMeasurementHooks;
  readCa(): Promise<Buffer>;
  readInput(ref: string): Promise<string>;
  preflight?(): Promise<void>;
  env?: NodeJS.ProcessEnv;
  /** Absolute operation deadline; can only shorten the 60 second ceiling. */
  deadline?: number;
  operationTimeoutMs?: number;
  requestTimeoutMs?: number;
  loadTimeoutMs?: number;
  signTimeoutMs?: number;
  /** Sanitized, non-fatal diagnostics. Cleanup problems never replace an operation's result. */
  notice?(notice: 'transit-latest-version-grew' | 'transit-revoke-failed' | 'transit-revoke-skipped-deadline'): void;
}

export function transitSignerProvider(record: TransitProvider, options: TransitSignerOptions): LedgerSignerProvider {
  // Host-owned values cannot be changed by a caller while an await is pending.
  const provider = structuredClone(record);
  const preflight = async () => { assertTransitEnvironment(options.env); await options.preflight?.(); assertTransitEnvironment(options.env); };
  return { name: 'openbao-transit', preflight, async load({ signal } = {}): Promise<LedgerSigner> {
    const started = Date.now();
    const deadline = Math.min(started + Math.max(0, Math.min(60_000, options.operationTimeoutMs ?? 60_000)), options.deadline ?? Infinity);
    // Leave cleanup inside the caller's deadline, including for operations shorter than 2 seconds.
    const workDeadline = deadline - Math.min(2000, Math.max(0, (deadline - started) / 5));
    const remaining = () => deadline - Date.now();
    let phaseDeadline = Math.min(workDeadline, Date.now() + (options.loadTimeoutMs ?? 60_000));
    const abort = new AbortController();
    const cancel = () => abort.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    const check = () => { if (abort.signal.aborted) throw failure('cancelled'); if (Date.now() >= Math.min(workDeadline, phaseDeadline)) throw failure('timeout'); };
    // Bound even a blocked credential-input/preflight await, not only HTTP requests.
    const bounded = async <T>(work: () => Promise<T>): Promise<T> => {
      check();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: () => void = () => {};
      try {
        return await Promise.race([work(), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(failure('timeout')), Math.max(0, Math.min(workDeadline, phaseDeadline) - Date.now()));
          onAbort = () => reject(failure('cancelled'));
          abort.signal.addEventListener('abort', onAbort, { once: true });
          if (abort.signal.aborted) onAbort();
        })]);
      } finally { clearTimeout(timer); abort.signal.removeEventListener('abort', onAbort); }
    };
    let transport: ReturnType<typeof signingOpenBaoTransport> | undefined;
    let token: string | undefined, owned = false, disposed = false, failed = false, signing = false, tokenDeadline = workDeadline;
    let disposing: Promise<void> | undefined;
    const request = async (path: string, method: string, body?: string, cleanup = false, probe = false) => {
      if (!cleanup) { check(); if (Date.now() >= tokenDeadline) throw failure('timeout'); await bounded(preflight); }
      assertTransitEnvironment(options.env);
      try {
        const reply = await transport!.request(path, { method, headers: { accept: 'application/json',
          ...(token ? { 'X-Vault-Token': token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body,
          deadline: cleanup ? deadline : Math.min(workDeadline, tokenDeadline, phaseDeadline), timeoutMs: Math.min(cleanup ? 2000 : 10_000, options.requestTimeoutMs ?? 10_000),
          ...(!cleanup ? { signal: abort.signal, onDispatched: () => options.measurement?.dispatched?.(path) } : {}) });
        if (probe) return reply;
        if (reply.status === 403) throw failure('denied');
        if (reply.status === 404) throw failure('key-missing');
        if (reply.status === 429 || reply.status >= 500) throw failure('unavailable');
        if (reply.status !== 200 && !(cleanup && reply.status === 204)) throw failure('malformed');
        return reply.json;
      } catch (error) {
        if (error instanceof OpenBaoTransportError) throw failure(error.reason);
        if (error instanceof EffectLedgerError) throw error;
        throw failure('unreachable');
      }
    };
    const dispose = (): Promise<void> => {
      if (disposing) return disposing;
      disposed = true;
      abort.abort();
      signal?.removeEventListener('abort', cancel);
      disposing = (async () => {
        // Revoke an owned token once. A failure after commit must not turn a saved record into a reported
        // failure (signer design §4), so cleanup reports a sanitized notice and never rejects. Past the
        // operation deadline no request is sent (§6: cleanup counts toward it); the lease is at most 60 s.
        let revoked = false;
        try {
          if (owned && token) {
            if (remaining() > 0) { await request('/v1/auth/token/revoke-self', 'POST', undefined, true); revoked = true; }
            else options.notice?.('transit-revoke-skipped-deadline');
          }
        } catch { options.notice?.('transit-revoke-failed'); }
        finally { token = undefined; transport?.dispose(); options.measurement?.cleaned?.({ owned, revoked }); }
      })();
      return disposing;
    };
    try {
      await bounded(preflight); check();
      let origin: URL;
      try { origin = new URL(provider.origin); } catch { throw failure('configuration'); }
      if (origin.protocol !== 'https:' || origin.origin !== provider.origin || !segment(provider.mount) || !segment(provider.key)
        || !Number.isSafeInteger(provider.keyVersion) || provider.keyVersion <= 0
        || !['approle', 'token-file'].includes(provider.auth.method)) throw failure('configuration');
      if (provider.auth.method === 'approle' && (!segment(provider.auth.mount) || provider.auth.maxTtlSeconds > 60
        || provider.auth.maxTtlSeconds <= 0 || provider.auth.secretIdUseBudget < 1)) throw failure('configuration');
      const ca = await bounded(options.readCa); check();
      if (!ca.length) throw failure('configuration');
      transport = signingOpenBaoTransport(provider.origin, ca);
      const input = async (ref: string) => {
        await bounded(preflight);
        const value = await bounded(() => options.readInput(ref));
        check(); await bounded(preflight);
        if (!safeValue(value)) throw failure('malformed');
        return value;
      };
      if (provider.auth.method === 'approle') {
        const auth = provider.auth;
        const role_id = await input(auth.roleIdRef), secret_id = await input(auth.secretIdRef);
        const login = await request(`/v1/auth/${auth.mount}/login`, 'POST', JSON.stringify({ role_id, secret_id }));
        if (!safeValue(login?.auth?.client_token)) throw failure('malformed');
        token = login.auth.client_token; owned = true;
        if (!Number.isSafeInteger(login.auth.lease_duration) || login.auth.lease_duration <= 0 || login.auth.lease_duration > auth.maxTtlSeconds) throw failure('malformed');
        tokenDeadline = Math.min(workDeadline, Date.now() + login.auth.lease_duration * 1000);
      } else token = await input(provider.auth.inputRef);
      const response = await request(`/v1/${provider.mount}/keys/${provider.key}`, 'GET');
      const descriptor = metadataSpki(response?.data, provider.keyVersion);
      if (descriptor.publicKey !== provider.publicSpkiDer) throw failure('integrity');
      if (options.measurement?.probe) await transitMeasurementProbes(options.measurement, provider, response.data,
        (path, method, body) => request(path, method, body, false, true));
      if (descriptor.latest > provider.keyVersion) options.notice?.('transit-latest-version-grew');
      await bounded(preflight); check();
      const publicKey = descriptor.publicKey;
      phaseDeadline = workDeadline;
      return { algorithm: 'ed25519', interaction: 'none', maxMessageBytes: 1024 * 1024,
        publicKey, keyid: sha256Digest(Buffer.from(publicKey, 'base64')), dispose,
        async sign(inputBytes, { signal: signSignal } = {}) {
          assertCaptureSigningAllowed();
          const bytes = Buffer.from(inputBytes);
          if (disposed || failed || signing) throw failure('unavailable');
          signing = true;
          phaseDeadline = Math.min(workDeadline, Date.now() + (options.signTimeoutMs ?? 60_000));
          const cancelSign = () => abort.abort();
          signSignal?.addEventListener('abort', cancelSign, { once: true });
          if (signSignal?.aborted) cancelSign();
          try {
            check();
            if (bytes.length > 1024 * 1024) throw failure('malformed');
            const body = JSON.stringify({ input: bytes.toString('base64'), key_version: provider.keyVersion, prehashed: false });
            if (Buffer.byteLength(body) > 1.5 * 1024 * 1024) throw failure('malformed');
            const result = await request(`/v1/${provider.mount}/sign/${provider.key}`, 'POST', body);
            const data = result?.data;
            if (!object(data) || Object.hasOwn(data, 'batch_results') || Object.hasOwn(result, 'batch_results')) throw failure('malformed');
            if (Object.hasOwn(data, 'key_version') && data.key_version !== provider.keyVersion) throw failure('integrity');
            if (typeof data.signature !== 'string') throw failure('malformed');
            const match = /^vault:v([1-9][0-9]*):(.+)$/.exec(data.signature);
            if (!match) throw failure('malformed');
            if (match[1] !== String(provider.keyVersion)) throw failure('integrity');
            const signature = canonicalBase64(match[2], 64);
            await bounded(preflight); check();
            return signature;
          } catch (error) { failed = true; throw error instanceof EffectLedgerError ? error : failure('malformed'); }
          finally { signing = false; signSignal?.removeEventListener('abort', cancelSign); }
        } };
    } catch (error) {
      await dispose();
      throw error instanceof EffectLedgerError ? error : failure('configuration');
    }
  } };
}
