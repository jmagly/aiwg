// T03/T05/T07: fake TLS KV-v2 server, exact immutable reads and ownership-aware cleanup.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { transitHttpsFixture } from '../../fixtures/effects/transit-https.js';
import { inputs, base, secret, publicSpkiDer } from '../../fixtures/effects/key-source-inputs.js';
import { keySourceProvider } from '../../../src/effects/key-sources.js';
import { readKvSource, type KvSource } from '../../../src/effects/key-source-kv.js';
import { SourceLifetime } from '../../../src/effects/key-source-lifetime.js';
import { TRANSIT_UNSAFE_ENV } from '../../../src/effects/transit-signer.js';
import { createPrivateKey } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { staticKeyProvider } from '../../../src/effects/keys.js';
import { openEffectLedger, initLedgerKeyring, recordIntent } from '../../../src/effects/ledger.js';
import { readAllSegments } from '../../../src/effects/reader.js';
import { sourceFailure } from '../../../src/effects/key-source-errors.js';
let server: Awaited<ReturnType<typeof transitHttpsFixture>>;
let record: KvSource, data: any;
beforeEach(async () => {
  for (const name of TRANSIT_UNSAFE_ENV) vi.stubEnv(name, undefined);
  server = await transitHttpsFixture();
  record = { ...base, kind: 'vault-kv-v2', origin: server.provider.origin, caFile: server.provider.caFile, mount: 'signing', path: 'ledger/key', field: 'private', kvVersion: 7, auth: server.provider.auth };
  data = { data: { data: { private: secret, unrelated: 'ignored' }, metadata: { version: 7, destroyed: false, deletion_time: '' } } };
  server.state.intercept = (path, response) => { if (path.includes('/signing/')) { response.end(JSON.stringify(data)); return true; } return false; };
});
afterEach(async () => { await server.close(); vi.unstubAllEnvs(); });
function provider() { return keySourceProvider(record, { ...inputs(), readCa: async () => server.ca, readInput: server.readInput }); }
it('one AppRole login and exact version/field; owned revoke only on disposal', async () => {
  const handle = await provider().load(); expect(handle.publicKey).toBe(publicSpkiDer);
  expect(server.operations).toEqual(['POST /v1/auth/approle/login', 'GET /v1/signing/data/ledger/key?version=7']);
  await handle.dispose(); await handle.dispose();
  expect(server.operations).toEqual(['POST /v1/auth/approle/login', 'GET /v1/signing/data/ledger/key?version=7', 'POST /v1/auth/token/revoke-self']);
});
it('borrowed token is never revoked', async () => {
  record.auth = { method: 'token-file', inputRef: 'token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } };
  const handle = await provider().load(); await handle.dispose();
  expect(server.operations).toEqual(['GET /v1/signing/data/ledger/key?version=7']);
});
it('revokes an owned token with its own budget after the operation deadline', async () => {
  const life = new SourceLifetime(), io = { ...inputs(), readCa: async () => server.ca, readInput: server.readInput };
  const result = await readKvSource(record, io, life);
  try {
    vi.spyOn(life, 'remaining', 'get').mockReturnValue(0);
    await expect(result.cleanup()).resolves.toBeUndefined();
    expect(server.operations.filter(route => route.endsWith('/revoke-self'))).toHaveLength(1);
  } finally { result.bytes.fill(0); life.close(); }
});
it('reports recorded=true when owned-token cleanup fails after an actual committed intent', async () => {
  const path = await mkdtemp(join(tmpdir(), 'source-cleanup-'));
  const scope = { tenant: 'fixture', project: 'fixture', subsystem: 'custom' as const };
  try {
    await initLedgerKeyring(openEffectLedger({ projectDir: path, scope, writer: 'init', keyProvider: staticKeyProvider(createPrivateKey({ key: Buffer.from(secret, 'base64'), format: 'der', type: 'pkcs8' })) }));
    const previous = server.state.intercept!;
    server.state.intercept = (route, response) => {
      if (route.endsWith('/revoke-self')) { response.writeHead(503).end('synthetic-private-canary'); return true; }
      return previous(route, response);
    };
    const ledger = openEffectLedger({ projectDir: path, scope, writer: 'cleanup', signerProvider: provider() });
    await expect(recordIntent(ledger, { kind: 'x.fixture.cleanup', target: 'x-cleanup:fixture', payloadDigest: `sha256:${'1'.repeat(64)}`, context: {} }))
      .rejects.toMatchObject({ reason: 'source-cleanup-failed', recorded: true, cleanup: 'failed' });
    expect((await readAllSegments(ledger.paths())).flatMap(segment => segment.lines)).toHaveLength(1);
    expect(server.operations.filter(route => route.includes('/signing/'))).toHaveLength(1);
    expect(server.operations.filter(route => route.endsWith('/revoke-self'))).toHaveLength(1);
  } finally { await rm(path, { recursive: true, force: true }); }
});
it('retains the primary cancellation on sign and repeated disposal when revocation also fails', async () => {
  let cancelled = false;
  const io = { ...inputs(), readCa: async () => server.ca, readInput: server.readInput,
    preflight: async () => { if (cancelled) throw sourceFailure('cancelled'); } };
  const handle = await keySourceProvider(record, io).load();
  server.state.intercept = (_route, response) => { response.writeHead(503).end('synthetic-private-error'); return true; };
  cancelled = true;
  await expect(handle.sign(Buffer.from('cancelled'))).rejects.toMatchObject({ reason: 'source-cancelled', cleanup: 'failed', recorded: false });
  await expect(handle.dispose()).rejects.toMatchObject({ reason: 'source-cancelled', cleanup: 'failed', recorded: false });
  expect(server.operations.filter(route => route.endsWith('/revoke-self'))).toHaveLength(1);
});
it.each(['wrong-version', 'deleted', 'destroyed', 'missing-field', 'wrong-key', 'renewable', 'short-lease'])('refuses %s and disposes the owned session', async mode => {
  if (mode === 'wrong-version') data.data.metadata.version = 8;
  if (mode === 'deleted') data.data.metadata.deletion_time = new Date().toISOString();
  if (mode === 'destroyed') data.data.metadata.destroyed = true;
  if (mode === 'missing-field') delete data.data.data.private;
  if (mode === 'wrong-key') data.data.data.private = 'not-a-key';
  if (mode === 'renewable') server.state.login.auth.renewable = true;
  if (mode === 'short-lease') server.state.login.auth.lease_duration = 1;
  await expect(provider().load()).rejects.toThrow();
  expect(server.operations.at(-1)).toBe('POST /v1/auth/token/revoke-self');
});
it.each([403, 404, 503, 302])('classifies HTTP %s without fallback or body disclosure', async status => {
  server.state.intercept = (path, response) => { if (!path.includes('/signing/')) return false; response.writeHead(status).end('<html>secret-body-canary</html>'); return true; };
  const reason = status === 403 ? 'denied' : status === 404 ? 'missing' : status === 503 ? 'vault-unavailable' : 'malformed';
  await expect(provider().load()).rejects.toMatchObject({ reason: `source-${reason}` });
  expect(server.operations.filter(p => p.includes('/signing/'))).toHaveLength(1);
});
it.each(['duplicate', 'utf8', 'oversized', 'compression'])('refuses %s response', async mode => {
  server.state.intercept = (path, res) => {
    if (!path.includes('/signing/')) return false;
    if (mode === 'compression') res.setHeader('content-encoding', 'gzip');
    res.end(mode === 'duplicate' ? '{"data":{},"data":' + JSON.stringify(data.data) + '}'
      : mode === 'utf8' ? Buffer.concat([Buffer.from('{"extra":"'), Buffer.from([0xff]), Buffer.from('",' + JSON.stringify(data).slice(1))])
      : mode === 'oversized' ? JSON.stringify({ ...data, padding: 'x'.repeat(65537) }) : JSON.stringify(data)); return true;
  };
  await expect(provider().load()).rejects.toMatchObject({ reason: 'source-malformed' });
});
it('aborts an in-flight read and rejects late output', async () => {
  server.state.intercept = (path, res) => { if (!path.includes('/signing/')) return false; setTimeout(() => res.end(JSON.stringify(data)), 100); return true; };
  const abort = new AbortController(); const pending = provider().load({ signal: abort.signal });
  setTimeout(() => abort.abort(), 50); await expect(pending).rejects.toMatchObject({ reason: 'source-cancelled' });
});
it('refuses a different CA without reaching the KV service', async () => {
  const other = await transitHttpsFixture();
  try {
    await expect(keySourceProvider(record, { ...inputs(), readCa: async () => other.ca, readInput: server.readInput }).load()).rejects.toMatchObject({ reason: 'source-tls-refused' });
    expect(server.operations).toEqual([]);
  } finally { await other.close(); }
});
it('the monotonic aggregate deadline survives wall-clock rollback during HTTP setup', async () => {
  record.auth = { method: 'token-file', inputRef: 'token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } };
  server.state.intercept = (path, res) => { if (!path.includes('/signing/')) return false;
    setTimeout(() => res.end(JSON.stringify(data)), 1000).unref(); return true; };
  const now = Date.now(), io = { ...inputs(), readMs: 50, readCa: async () => server.ca, readInput: async () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(now).mockReturnValue(now - 3_600_000);
    return 'synthetic-borrowed-token';
  } };
  const started = performance.now();
  try {
    await expect(keySourceProvider(record, io).load()).rejects.toMatchObject({ reason: 'source-timed-out' });
    expect(performance.now() - started).toBeLessThan(500);
  } finally { vi.restoreAllMocks(); }
});

it('waits for owned-token revocation after the handle operation budget is exhausted', async () => {
  const notice = vi.fn(), handle = await keySourceProvider(record, { ...inputs(), totalMs: 8000,
    readCa: async () => server.ca, readInput: server.readInput, notice }).load();
  const previous = server.state.intercept!;
  server.state.intercept = (route, response) => {
    if (route.endsWith('/revoke-self')) { setTimeout(() => response.writeHead(204).end(), 30); return true; }
    return previous(route, response);
  };
  const { performance: monotonic } = await import('node:perf_hooks');
  const clock = vi.spyOn(monotonic, 'now').mockReturnValue(monotonic.now() + 9000);
  try { await expect(handle.dispose()).resolves.toBeUndefined(); }
  finally { clock.mockRestore(); }
  expect(server.operations.filter(route => route.endsWith('/revoke-self'))).toHaveLength(1);
  expect(notice).not.toHaveBeenCalled();
});
it('bounds a failed revoke independently of an expired operation and reports only the failed attempt', async () => {
  const life = new SourceLifetime(), notice = vi.fn();
  const result = await readKvSource(record, { ...inputs(), readCa: async () => server.ca, readInput: server.readInput, notice }, life);
  vi.spyOn(life, 'remaining', 'get').mockReturnValue(0);
  server.state.intercept = () => true;
  const started = performance.now();
  try { await expect(result.cleanup()).rejects.toMatchObject({ reason: 'source-manager-refused' }); }
  finally { result.bytes.fill(0); life.close(); vi.restoreAllMocks(); }
  expect(performance.now() - started).toBeGreaterThan(1500);
  expect(performance.now() - started).toBeLessThan(3000);
  expect(server.operations.filter(route => route.endsWith('/revoke-self'))).toHaveLength(1);
  expect(notice.mock.calls).toEqual([['source-revoke-failed']]);
});
