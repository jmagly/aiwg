// Immutable KV-v2 reads reuse the transit HTTPS transport with operation-owned authentication.
import { signingOpenBaoTransport, OpenBaoTransportError } from '../decision/openbao-transport.js';
import type { HostProvider } from './host-registry/schema-types.js';
import { sourceFailure } from './key-source-errors.js';
import { SourceLifetime } from './key-source-lifetime.js';
import { EffectLedgerError } from './errors.js';
import { SourceCleanupError } from './key-source-cleanup.js';
export type KvSource = Extract<HostProvider, { kind: 'vault-kv-v2' }>;
export interface KvInputs {
  readInput(ref: string): Promise<string>;
  readCa(): Promise<Buffer>;
  preflight(): Promise<void>;
  notice?(code: 'source-revoke-failed' | 'source-cleanup-failed'): void;
}
const safeToken = (value: unknown): value is string => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value);
export async function readKvSource(provider: KvSource, io: KvInputs, life: SourceLifetime) {
  let token: string | undefined, owned = false;
  let transport: ReturnType<typeof signingOpenBaoTransport> | undefined;
  let disposed: Promise<void> | undefined;
  const cleanup = () => disposed ??= (async () => {
    let failed = false;
    try {
      if (owned && token) {
        const reply = await transport!.request('/v1/auth/token/revoke-self', {
        method: 'POST', headers: { 'X-Vault-Token': token }, deadline: Date.now() + 2000, timeoutMs: 2000 });
        if (![200, 204].includes(reply.status)) { failed = true; io.notice?.('source-revoke-failed'); }
      }
    } catch { failed = true; io.notice?.('source-revoke-failed'); }
    finally { token = undefined; transport?.dispose(); }
    if (failed) throw sourceFailure('manager-refused');
  })();
  const request = async (path: string, method: string, body?: string) => {
    await life.run(io.preflight);
    try {
      const reply = await life.run(() => transport!.request(path, { method, body, signal: life.controller.signal,
        deadline: Date.now() + Math.max(1, life.readEnd - performance.now()),
        headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { 'X-Vault-Token': token } : {}) } }));
      if (reply.status === 403) throw sourceFailure('denied');
      if (reply.status === 404) throw sourceFailure('missing');
      if (reply.status >= 500 || reply.status === 429) throw sourceFailure('vault-unavailable');
      if (reply.status !== 200) throw sourceFailure('malformed');
      life.check(true); await life.run(io.preflight);
      return reply.json;
    } catch (error) {
      if (error instanceof OpenBaoTransportError) throw sourceFailure(error.reason === 'timeout' ? 'timed-out' : error.reason);
      throw error;
    }
  };
  try {
    const ca = await life.run(io.readCa);
    if (!ca.length || new URL(provider.origin).origin !== provider.origin || !Number.isSafeInteger(provider.kvVersion) || provider.kvVersion < 1
      || [provider.mount, provider.field, ...provider.path.split('/')].some(s => !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(s) || s === '.' || s === '..')) throw sourceFailure('configuration');
    transport = signingOpenBaoTransport(provider.origin, ca);
    const input = async (ref: string) => { const value = await life.run(() => io.readInput(ref)); if (!safeToken(value)) throw sourceFailure('malformed'); return value; };
    if (provider.auth.method === 'approle') {
      const auth = provider.auth;
      if (auth.maxTtlSeconds > 60 || auth.maxTtlSeconds < 1 || auth.secretIdUseBudget < 1) throw sourceFailure('configuration');
      const role_id = await input(auth.roleIdRef), secret_id = await input(auth.secretIdRef);
      const login = await request(`/v1/auth/${auth.mount}/login`, 'POST', JSON.stringify({ role_id, secret_id }));
      if (!safeToken(login?.auth?.client_token)) throw sourceFailure('malformed');
      token = login.auth.client_token; owned = true;
      if (!Number.isSafeInteger(login.auth.lease_duration) || login.auth.lease_duration < Math.ceil(life.remaining / 1000)
        || login.auth.lease_duration > auth.maxTtlSeconds || login.auth.renewable !== false) throw sourceFailure('malformed');
    } else token = await input(provider.auth.inputRef);
    const result = await request(`/v1/${provider.mount}/data/${provider.path}?version=${provider.kvVersion}`, 'GET');
    const metadata = result?.data?.metadata;
    if (!metadata || metadata.version !== provider.kvVersion || metadata.destroyed !== false || metadata.deletion_time !== ''
      || typeof result?.data?.data?.[provider.field] !== 'string') throw sourceFailure('malformed');
    return { bytes: Buffer.from(result.data.data[provider.field], 'utf8'), cleanup };
  } catch (error) {
    try { await cleanup(); } catch { throw new SourceCleanupError(false, error instanceof EffectLedgerError ? error : undefined); }
    throw error;
  }
}
