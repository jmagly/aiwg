// T06/T07 negative wire cases use real TLS and synthetic, operation-scoped credentials.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { transitHttpsFixture } from '../../fixtures/effects/transit-https.js';
import { transitSignerProvider, TRANSIT_UNSAFE_ENV, type TransitSignerOptions } from '../../../src/effects/transit-signer.js';
import { signVerifiedBytes } from '../../../src/effects/keys.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EffectLedger, initLedgerKeyring, recordIntent } from '../../../src/effects/ledger.js';
import { verifyLedger } from '../../../src/effects/verify.js';
import { memoryCheckpointSink } from '../../../src/effects/checkpoint-sinks.js';
import { comment, scope } from './helpers.js';
let fixture: Awaited<ReturnType<typeof transitHttpsFixture>>;
const handles: Array<{ dispose(): Promise<void> }> = [];
const allowed = ['POST /v1/auth/approle/login', 'GET /v1/transit/keys/ledger', 'POST /v1/transit/sign/ledger', 'POST /v1/auth/token/revoke-self'];
beforeEach(async () => {
  for (const name of TRANSIT_UNSAFE_ENV) vi.stubEnv(name, undefined);
  fixture = await transitHttpsFixture();
});
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.dispose().catch(() => {});
  expect(fixture.operations.every(op => allowed.includes(op))).toBe(true);
  for (const op of allowed) expect(fixture.operations.filter(item => item === op).length).toBeLessThanOrEqual(1);
  await fixture.close(); vi.restoreAllMocks(); vi.unstubAllEnvs();
});
function provider(options: Partial<TransitSignerOptions> = {}) {
  return transitSignerProvider(fixture.provider, { readCa: async () => fixture.ca, readInput: fixture.readInput, env: {}, ...options });
}
async function load(options: Partial<TransitSignerOptions> = {}) { const handle = await provider(options).load(); handles.push(handle); return handle; }
async function refuses(pending: Promise<unknown>, reason: string) {
  const error = await pending.then(() => { throw new Error('expected refusal'); }, error => error);
  expect(error).toMatchObject({ reason });
  const output = JSON.stringify(error) + String(error);
  for (const secret of ['synthetic-owned-token', 'synthetic-borrowed-token', 'synthetic-role-id', 'synthetic-secret-id', fixture.provider.origin, 'response-secret']) expect(output.includes(secret)).toBe(false);
}
describe('OpenBao transit signer', () => {
  it('uses only login, pinned metadata, exact sign, owned revoke-self', async () => {
    const handle = await load();
    await signVerifiedBytes(handle, Buffer.from([0, 255, 1, 13, 10]), handle);
    expect(fixture.signBodies).toEqual([{ input: Buffer.from([0, 255, 1, 13, 10]).toString('base64'), key_version: 1, prehashed: false }]);
    expect(JSON.stringify(handle)).not.toContain('synthetic');
    await handle.dispose(); await handle.dispose();
    expect(fixture.operations).toEqual(allowed);
    expect(fixture.connections).toEqual(['close', 'close', 'close', 'close']);
  });
  it('never revokes or renews a borrowed token-file', async () => {
    fixture.provider.auth = { method: 'token-file', inputRef: 'token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } };
    const handle = await load(); await signVerifiedBytes(handle, Buffer.from('x'), handle); await handle.dispose();
    expect(fixture.operations).toEqual(allowed.slice(1, 3));
  });
  it.each([['metadata', 503, 'unavailable'], ['metadata', 403, 'denied'], ['metadata', 404, 'key-missing'],
    ['metadata', 302, 'malformed'], ['metadata', 429, 'unavailable'], ['metadata', 500, 'unavailable'], ['metadata', 502, 'unavailable'],
    ['sign', 403, 'denied'], ['sign', 503, 'unavailable'], ['login', 403, 'denied']] as const)('%s HTTP %s maps to %s without replay', async (phase, status, reason) => {
    const target = phase === 'metadata' ? '/keys/' : phase === 'login' ? '/login' : '/sign/';
    fixture.state.intercept = (path, res) => { if (!path.includes(target)) return false; res.writeHead(status, { location: `${fixture.provider.origin}/forbidden` }).end('{"errors":["response-secret"]}'); return true; };
    if (phase !== 'sign') await refuses(provider().load(), `transit-${reason}`);
    else { const handle = await load(); await refuses(handle.sign(Buffer.from('x')), `transit-${reason}`); await refuses(handle.sign(Buffer.from('x')), 'transit-unavailable'); }
  });
  it('maps connection failure to unreachable', async () => { await fixture.stop(); await refuses(provider().load(), 'transit-unreachable'); expect(fixture.operations).toEqual([]); });
  it('uses the registered CA and refuses a different CA', async () => {
    const other = await transitHttpsFixture();
    try { await refuses(provider({ readCa: async () => other.ca }).load(), 'transit-tls-refused'); }
    finally { await other.close(); }
    expect(fixture.operations).toEqual([]);
  });
  it.each(TRANSIT_UNSAFE_ENV)('refuses %s before CA or input reads, names only variables', async name => {
    const readCa = vi.fn(), readInput = vi.fn();
    vi.stubEnv(name, 'response-secret');
    const error = await provider({ readCa, readInput }).load().catch(error => error);
    expect(error.message).toBe(`Unset ${name} for this command.`);
    expect(error.reason).toBe('transit-environment');
    expect(readCa).not.toHaveBeenCalled(); expect(readInput).not.toHaveBeenCalled(); expect(fixture.operations).toEqual([]);
  });
  it('reports every set proxy variable including empty values', async () => {
    vi.stubEnv('HTTP_PROXY', ''); vi.stubEnv('no_proxy', 'response-secret');
    await expect(provider().load()).rejects.toThrow('Unset HTTP_PROXY, no_proxy for this command.');
  });
  it('refuses a slow response at the absolute request deadline', async () => {
    fixture.state.intercept = (path, res) => {
      if (!path.includes('/keys/')) return false;
      res.writeHead(200); res.write('{');
      const timer = setInterval(() => res.write(' '), 5);
      res.on('close', () => clearInterval(timer)); return true;
    };
    await refuses(provider({ requestTimeoutMs: 50 }).load(), 'transit-timeout');
  });
  it('a shorter whole operation deadline wins, including cleanup', async () => {
    fixture.state.intercept = (_path, res) => { res.writeHead(200); res.write('{'); return true; };
    const start = Date.now(); await refuses(provider({ operationTimeoutMs: 50, requestTimeoutMs: 1000 }).load(), 'transit-timeout');
    expect(Date.now() - start).toBeLessThan(1000);
  });
  it('bounds a blocked input without making a request', async () => {
    await refuses(provider({ operationTimeoutMs: 30, readInput: () => new Promise(() => {}) }).load(), 'transit-timeout');
    expect(fixture.operations).toEqual([]);
  });
  it.each(['oversized', 'compressed', 'invalid-json'])('refuses %s response', async mode => {
    fixture.state.intercept = (path, res) => {
      if (!path.includes('/keys/')) return false;
      res.writeHead(200, mode === 'compressed' ? { 'content-encoding': 'gzip' } : {});
      res.end(mode === 'invalid-json' ? '{response-secret' : JSON.stringify({ data: fixture.state.metadata,
        ...(mode === 'oversized' ? { padding: 'x'.repeat(65537) } : {}) })); return true;
    };
    await refuses(provider().load(), 'transit-malformed');
  });
  it('cancels before any input access', async () => {
    const cancel = new AbortController(); cancel.abort();
    await refuses(provider().load({ signal: cancel.signal }), 'transit-cancelled'); expect(fixture.operations).toEqual([]);
  });
  it('cancels an in-flight sign and still revokes its owned token', async () => {
    const handle = await load(); const cancel = new AbortController();
    fixture.state.intercept = (path, res) => { if (!path.includes('/sign/')) return false; res.writeHead(200); res.write('{'); cancel.abort(); return true; };
    await refuses(handle.sign(Buffer.from('x'), { signal: cancel.signal }), 'transit-cancelled');
    await handle.dispose(); expect(fixture.operations).toEqual(allowed);
  });
  it.each(['type', 'derived', 'supports_signing', 'exportable', 'allow_plaintext_backup', 'public_key', 'latest_version', 'min_encryption_version'])('rejects malformed or unsafe metadata %s', async field => {
    const values: Record<string, unknown> = { type: 'rsa', derived: true, supports_signing: false, exportable: true,
      allow_plaintext_backup: true, public_key: Buffer.alloc(31).toString('base64'), latest_version: '1', min_encryption_version: '0' };
    if (field === 'public_key') fixture.state.metadata.keys['1'].public_key = values[field]; else fixture.state.metadata[field] = values[field];
    await refuses(provider().load(), 'transit-malformed');
  });
  it('rejects noncanonical public-key base64', async () => { fixture.state.metadata.keys['1'].public_key += '\n'; await refuses(provider().load(), 'transit-malformed'); });
  it('compares metadata SPKI to the host pin before returning a handle', async () => {
    fixture.provider.publicSpkiDer = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    await refuses(provider().load(), 'transit-integrity'); expect(fixture.operations.some(x => x.includes('/sign/'))).toBe(false);
  });
  it('distinguishes a missing pinned version', async () => { delete fixture.state.metadata.keys['1']; await refuses(provider().load(), 'transit-version-missing'); });
  it.each(['disabled', 'minimum'])('refuses a disabled pinned version (%s)', async mode => {
    if (mode === 'disabled') fixture.state.metadata.keys['1'].disabled = true; else fixture.state.metadata.min_encryption_version = 2;
    await refuses(provider().load(), 'transit-version-disabled');
  });
  it('allows an old pinned version and treats latest growth as a notice', async () => {
    fixture.state.metadata.latest_version = 5; const notice = vi.fn();
    const handle = await load({ notice }); await signVerifiedBytes(handle, Buffer.from('old pin'), handle);
    expect(notice).toHaveBeenCalledExactlyOnceWith('transit-latest-version-grew'); expect(fixture.signBodies[0].key_version).toBe(1);
  });
  it.each([
    [{ signature: 'vault:v2:' + Buffer.alloc(64).toString('base64') }, 'integrity'],
    [{ signature: 'vault:v01:' + Buffer.alloc(64).toString('base64') }, 'malformed'],
    [{ signature: 'vault:v1:' + Buffer.alloc(63).toString('base64') }, 'malformed'],
    [{ signature: 'vault:v1:' + Buffer.alloc(64).toString('base64').replace(/=+$/, '') }, 'malformed'],
    [{ signature: 'vault:v1:' + Buffer.alloc(64).toString('base64'), key_version: 2 }, 'integrity'],
    [{ signature: 'vault:v1:' + Buffer.alloc(64).toString('base64'), batch_results: [] }, 'malformed'],
    [{ batch_results: null }, 'malformed'], [{ signature: null }, 'malformed'],
  ])('rejects malformed or mismatched signature %#', async (data, reason) => {
    fixture.state.signature = data; const handle = await load(); await refuses(handle.sign(Buffer.from('x')), `transit-${reason}`);
  });
  it('shared local verification rejects wrong signature bytes', async () => {
    fixture.state.signature = { signature: 'vault:v1:' + Buffer.alloc(64).toString('base64') };
    const handle = await load(); await refuses(signVerifiedBytes(handle, Buffer.from('x'), handle), 'signer-signature-invalid');
  });
  it('refuses messages above 1 MiB before dispatch', async () => {
    const handle = await load(); await refuses(handle.sign(Buffer.alloc(1024 * 1024 + 1)), 'transit-malformed'); expect(fixture.signBodies).toEqual([]);
  });
  it('accepts the 1 MiB message boundary within the sign-body ceiling', async () => {
    const handle = await load(); await signVerifiedBytes(handle, Buffer.alloc(1024 * 1024), handle);
    expect(Buffer.byteLength(JSON.stringify(fixture.signBodies[0]))).toBeLessThan(1.5 * 1024 * 1024);
  });
  it('refuses invalid owned token TTL and revokes without retry', async () => {
    fixture.state.login.auth.lease_duration = 61; await refuses(provider().load(), 'transit-malformed');
    expect(fixture.operations).toEqual([allowed[0], allowed[3]]);
  });
  it('does not login again after owned-token expiry', async () => {
    fixture.state.login.auth.lease_duration = 1; const handle = await load();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1500);
    await refuses(handle.sign(Buffer.from('x')), 'transit-timeout'); expect(fixture.signBodies).toEqual([]);
  });
  it.each([0, -1, 1.5, '1'])('refuses an invalid pinned version %s before input reads', async version => {
    fixture.provider.keyVersion = version as number; const readInput = vi.fn();
    await refuses(provider({ readInput }).load(), 'transit-configuration'); expect(readInput).not.toHaveBeenCalled();
  });
  it('never revokes a denied borrowed token', async () => {
    fixture.provider.auth = { method: 'token-file', inputRef: 'token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } };
    fixture.state.intercept = (_path, res) => { res.writeHead(403).end('{}'); return true; };
    await refuses(provider().load(), 'transit-denied'); expect(fixture.operations).toEqual([allowed[1]]);
  });
  it('bounds the routine load phase independently of the whole operation', async () => {
    await refuses(provider({ loadTimeoutMs: 30, operationTimeoutMs: 5000, readInput: () => new Promise(() => {}) }).load(), 'transit-timeout');
    expect(fixture.operations).toEqual([]);
  });
  it('bounds the routine sign phase independently of the whole operation', async () => {
    const handle = await load({ signTimeoutMs: 30, operationTimeoutMs: 5000 });
    fixture.state.intercept = (path, res) => { if (!path.includes('/sign/')) return false; res.writeHead(200); res.write('{'); return true; };
    await refuses(handle.sign(Buffer.from('x')), 'transit-timeout');
  });
  it('dispose cancels an in-flight sign without releasing a late signature', async () => {
    const handle = await load();
    fixture.state.intercept = (path, res) => { if (!path.includes('/sign/')) return false; res.writeHead(200); res.write('{'); void handle.dispose(); return true; };
    await refuses(handle.sign(Buffer.from('x')), 'transit-cancelled');
  });
  it('reports a cleanup refusal as a notice, never as a failure, and never retries it', async () => {
    const notices: string[] = [];
    const handle = await load({ notice: notice => notices.push(notice) });
    fixture.state.intercept = (path, res) => { if (!path.includes('revoke-self')) return false; res.writeHead(403).end('response-secret'); return true; };
    await expect(handle.dispose()).resolves.toBeUndefined(); await expect(handle.dispose()).resolves.toBeUndefined();
    expect(fixture.operations.filter(op => op.includes('revoke-self'))).toHaveLength(1);
    expect(notices).toEqual(['transit-revoke-failed']);
    expect(JSON.stringify(notices)).not.toContain('response-secret');
  });
  it('sends no revoke past the operation deadline and reports the skip', async () => {
    const notices: string[] = [];
    const handle = await load({ operationTimeoutMs: 400, notice: notice => notices.push(notice) });
    await new Promise(resolve => setTimeout(resolve, 500));
    await expect(handle.dispose()).resolves.toBeUndefined();
    expect(fixture.operations).toEqual([allowed[0], allowed[1]]);
    expect(notices).toEqual(['transit-revoke-skipped-deadline']);
  });
  it('refuses a second concurrent sign on the same handle', async () => {
    const handle = await load();
    const first = handle.sign(Buffer.from('one'));
    await refuses(handle.sign(Buffer.from('two')), 'transit-unavailable');
    await expect(first).resolves.toBeInstanceOf(Buffer);
    expect(fixture.operations.filter(op => op.includes('/sign/'))).toHaveLength(1);
  });
  it('a revoke failure after commit leaves the saved record reported as saved', async () => {
    const notices: string[] = [];
    fixture.state.intercept = (path, res) => { if (!path.includes('revoke-self')) return false; res.writeHead(403).end('response-secret'); return true; };
    const directory = await mkdtemp(join(tmpdir(), 'transit-commit-'));
    try {
      const ledger = new EffectLedger({ projectDir: directory, scope, writer: 'transit-test', sink: memoryCheckpointSink(),
        signerProvider: provider({ notice: notice => notices.push(notice) }) });
      await initLedgerKeyring(ledger);
      await expect(recordIntent(ledger, comment())).resolves.toBeDefined();
      const verified = await verifyLedger(ledger);
      expect(verified.ok).toBe(true);
      expect(notices.length).toBeGreaterThan(0);
      expect(new Set(notices)).toEqual(new Set(['transit-revoke-failed']));
    } finally {
      // Each ledger operation is its own session; reset the per-test single-use invariant checked in afterEach.
      fixture.operations.length = 0;
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('reserves owned-token cleanup within a shorter whole-operation deadline', async () => {
    fixture.state.intercept = (path, res) => { if (!path.includes('/keys/')) return false; res.writeHead(200); res.write('{'); return true; };
    const start = Date.now();
    await refuses(provider({ operationTimeoutMs: 300 }).load(), 'transit-timeout');
    expect(Date.now() - start).toBeLessThan(600);
    expect(fixture.operations).toEqual([allowed[0], allowed[1], allowed[3]]);
  });
  it('an absolute caller deadline wins over the 60 second default', async () => {
    const start = Date.now();
    await refuses(provider({ deadline: Date.now() + 50, readInput: () => new Promise(() => {}) }).load(), 'transit-timeout');
    expect(Date.now() - start).toBeLessThan(1000); expect(fixture.operations).toEqual([]);
  });
  it('refuses credential values containing header control characters before login', async () => {
    await refuses(provider({ readInput: async () => 'synthetic-secret-id\r\nheader' }).load(), 'transit-malformed');
    expect(fixture.operations).toEqual([]);
  });
});
