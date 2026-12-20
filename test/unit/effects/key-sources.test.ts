// T01/T02/T05/T07/T08/T10: exported-source boundary tests use fake CLIs, never a real account.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { keySourceProvider, parseExportedKey, assertSourceMutation } from '../../../src/effects/key-sources.js';
import { TRANSIT_UNSAFE_ENV } from '../../../src/effects/transit-signer.js';
import { signVerifiedBytes, LedgerSigningKey } from '../../../src/effects/keys.js';
import { readManagerSource, type ManagerSource } from '../../../src/effects/key-source-managers.js';
import { SourceLifetime } from '../../../src/effects/key-source-lifetime.js';
import { manager, inputs, secret, publicSpkiDer } from '../../fixtures/effects/key-source-inputs.js';
beforeEach(() => { for (const name of TRANSIT_UNSAFE_ENV) vi.stubEnv(name, undefined); });
afterEach(() => vi.unstubAllEnvs());
it.each(['onepassword', 'bitwarden'] as const)('loads %s with fixed child argv and isolated environment', async kind => {
  const io = inputs(), provider = keySourceProvider(manager(kind), io), handle = await provider.load();
  try {
    expect(handle.publicKey).toBe(publicSpkiDer);
    expect(await signVerifiedBytes(handle, Buffer.from('exact bytes'), handle)).toMatch(/^[A-Za-z0-9+/]+=*$/);
    const commands = vi.mocked(io.run).mock.calls.map(([command]) => command);
    expect(commands.map(c => c.args)).toEqual(kind === 'onepassword' ? [['--config', '/private/op', '--account', 'signing-account', 'read', '--no-newline', 'op://signing-vault/signing-item/private-key']]
      : [['status', '--nointeraction'], ['sync', '--nointeraction'], ['get', 'password', '22222222-2222-4222-8222-222222222222', '--raw', '--nointeraction']]);
    for (const command of commands) {
      expect(JSON.stringify(command.args)).not.toContain('synthetic-session-canary');
      expect(command.env).not.toHaveProperty('HOME');
      expect(command.env).not.toHaveProperty('NODE_OPTIONS');
      expect(command.env[kind === 'onepassword' ? 'OP_SERVICE_ACCOUNT_TOKEN' : 'BW_SESSION']).toBe('synthetic-session-canary');
      expect(command.env).not.toHaveProperty(kind === 'onepassword' ? 'BW_SESSION' : 'OP_SERVICE_ACCOUNT_TOKEN');
    }
    expect(process.env.BW_SESSION).toBeUndefined(); expect(process.env.OP_SERVICE_ACCOUNT_TOKEN).toBeUndefined();
    if (kind === 'bitwarden') expect(io.withStateLock).toHaveBeenCalledTimes(1);
  } finally { await handle.dispose(); }
  await expect(handle.sign(Buffer.from('closed'))).rejects.toMatchObject({ reason: 'source-cancelled' });
});
it.each(['silent-exit1', 'stderr-exit1', 'malformed', 'null-status', 'oversized', 'locked', 'wrong-server', 'wrong-user', 'sync-failed'])('refuses %s without fallback or leak', async mode => {
  const io = inputs(mode);
  const expected = ['malformed', 'null-status'].includes(mode) ? 'malformed' : mode === 'oversized' ? 'oversized' : 'manager-refused';
  await expect(keySourceProvider(manager('bitwarden'), io).load()).rejects.toMatchObject({ reason: `source-${expected}` });
  expect(vi.mocked(io.run).mock.calls.length).toBeLessThanOrEqual(3);
});
it('reloads and refuses a later lock instead of retaining a provider cache', async () => {
  const io = inputs(), provider = keySourceProvider(manager('bitwarden'), io);
  const key = await provider.load(); await key.dispose(); io.environment.SOURCE_FIXTURE_MODE = 'locked';
  await expect(provider.load()).rejects.toMatchObject({ reason: 'source-manager-refused' });
  expect(io.readInput).toHaveBeenCalledTimes(2);
});
it('bounds a hanging helper and honours a pre-cancelled operation', async () => {
  const io = inputs('hang'); io.readMs = 100;
  const started = performance.now();
  await expect(keySourceProvider(manager('onepassword'), io).load()).rejects.toMatchObject({ reason: 'source-timed-out' });
  expect(performance.now() - started).toBeLessThan(1500);
  const abort = new AbortController(); abort.abort();
  vi.mocked(io.run).mockClear();
  await expect(keySourceProvider(manager('onepassword'), io).load({ signal: abort.signal })).rejects.toMatchObject({ reason: 'source-cancelled' });
  expect(io.run).not.toHaveBeenCalled();
});
it('qualification refusal precedes all private I/O', async () => {
  const io = inputs(); io.qualify = vi.fn(async () => { throw new Error('unqualified'); });
  await expect(keySourceProvider(manager('onepassword'), io).load()).rejects.toMatchObject({ reason: 'source-configuration' });
  expect(io.readInput).not.toHaveBeenCalled(); expect(io.run).not.toHaveBeenCalled(); expect(io.readCa).not.toHaveBeenCalled();
});
it('wipes manager output when the protected preflight changes after the helper returns', async () => {
  const io = inputs(); let changed = false; const bytes = Buffer.from(secret);
  io.preflight = vi.fn(async () => { if (changed) throw new Error('protected source changed'); });
  io.run = vi.fn(async () => { changed = true; return bytes; });
  await expect(keySourceProvider(manager('onepassword'), io).load()).rejects.toMatchObject({ reason: 'source-configuration' });
  expect(bytes.every(byte => byte === 0)).toBe(true);
});
it.each([false, true])('desktop op refuses before input access, interactive=%s', async interactive => {
  const record = manager('onepassword'); if (record.kind !== 'onepassword') throw new Error();
  record.session = { mode: 'desktop' }; record.interaction = 'required';
  const io = inputs(); io.interactive = interactive;
  await expect(keySourceProvider(record, io).preflight!()).rejects.toMatchObject({ reason: 'source-unsupported-profile' });
  await expect(keySourceProvider(record, io).load()).rejects.toMatchObject({ reason: 'source-unsupported-profile' });
  expect(io.run).not.toHaveBeenCalled(); expect(io.readInput).not.toHaveBeenCalled();
});
it('the manager reader independently refuses desktop IPC before constructing a helper command', async () => {
  const record = manager('onepassword') as ManagerSource;
  if (record.kind !== 'onepassword') throw new Error(); record.session = { mode: 'desktop' };
  const io = inputs(), life = new SourceLifetime(); io.interactive = true;
  try { await expect(readManagerSource(record, io, life)).rejects.toMatchObject({ reason: 'source-unsupported-profile' }); }
  finally { life.close(); }
  expect(io.readInput).not.toHaveBeenCalled(); expect(io.run).not.toHaveBeenCalled();
});
it.each(['onepassword', 'bitwarden'] as const)('refuses %s without dedicated signing scope', async kind => {
  const record = manager(kind) as any;
  record[kind === 'onepassword' ? 'dedicatedSigningVault' : 'dedicatedSigningAccount'] = false;
  const io = inputs(); await expect(keySourceProvider(record, io).load()).rejects.toMatchObject({ reason: 'source-configuration' });
  expect(io.run).not.toHaveBeenCalled(); expect(io.readInput).not.toHaveBeenCalled();
});
it.each(['onepassword', 'bitwarden'] as const)('refuses %s mutation before private I/O', kind => {
  expect(() => assertSourceMutation(manager(kind), 'rotate')).toThrow('read-only');
  expect(() => assertSourceMutation(manager(kind), 'provision')).toThrow('read-only');
});
it.each(['', '\n', '\r\n'])('accepts only canonical new-source encoding with %j suffix', suffix => {
  const bytes = Buffer.from(secret + suffix); expect(parseExportedKey(bytes, publicSpkiDer).publicKey).toBe(publicSpkiDer); expect(bytes.every(b => b === 0)).toBe(true);
});
it.each([secret + '\n\n', ' ' + secret, secret.slice(0, 32) + '\n' + secret.slice(32), secret + 'AA==', JSON.stringify(secret), 'aa'.repeat(32), '-----BEGIN PRIVATE KEY-----', secret.replace('MC4', 'MC_')])('refuses noncanonical encoding', value => {
  expect(() => parseExportedKey(Buffer.from(value), publicSpkiDer)).toThrow('malformed');
});
it('checks the host pin before returning any signer', async () => {
  const record = manager('onepassword'); record.publicSpkiDer = 'wrong-pin';
  await expect(keySourceProvider(record, inputs()).load()).rejects.toMatchObject({ reason: 'source-key-pin-mismatch' });
});
it.each(TRANSIT_UNSAFE_ENV)('refuses network selector %s before private I/O', async name => {
  const io = inputs(); io.env = { [name]: 'synthetic-value' };
  await expect(keySourceProvider(manager('onepassword'), io).load()).rejects.toMatchObject({ reason: 'transit-environment' });
  expect(io.readInput).not.toHaveBeenCalled(); expect(io.run).not.toHaveBeenCalled();
});
it('stops TPM without trusting configured metadata or reaching a helper', async () => {
  const record = { ...manager('onepassword'), kind: 'tpm-credential' } as any;
  const io = inputs(); await expect(keySourceProvider(record, io).load()).rejects.toMatchObject({ reason: 'source-configuration' });
  expect(io.run).not.toHaveBeenCalled(); expect(io.readInput).not.toHaveBeenCalled();
});

it.each(['itemId', 'userId'])('L4 rejects a Bitwarden %s name before any helper/search', async field => {
  const record = manager('bitwarden') as any; record[field] = 'signing-key-name';
  const io = inputs();
  await expect(keySourceProvider(record, io).load()).rejects.toMatchObject({ reason: 'source-configuration' });
  expect(io.run).not.toHaveBeenCalled(); expect(io.readInput).not.toHaveBeenCalled();
});
it.each(['before', 'during'])('X2 reserves the final two seconds from signing %s preflight', async when => {
  const { performance: monotonic } = await import('node:perf_hooks');
  const io = inputs(); io.totalMs = 8000;
  const start = monotonic.now(), handle = await keySourceProvider(manager('onepassword'), io).load();
  const clock = vi.spyOn(monotonic, 'now').mockReturnValue(start + (when === 'before' ? 6500 : 5500));
  io.preflight = vi.fn(async () => { clock.mockReturnValue(start + 6500); });
  // The factory closes over io, so the replacement preflight applies to this sign only.
  const signing = vi.spyOn(LedgerSigningKey.prototype, 'sign');
  try {
    await expect(handle.sign(Buffer.from('too late to sign'))).rejects.toMatchObject({ reason: 'source-timed-out' });
    expect(signing).not.toHaveBeenCalled();
  } finally { signing.mockRestore(); clock.mockRestore(); await handle.dispose(); }
});

it('X2 rejects a signature that completes inside the reserved cleanup budget', async () => {
  const { performance: monotonic } = await import('node:perf_hooks');
  const io = inputs(); io.totalMs = 8000;
  const start = monotonic.now(), handle = await keySourceProvider(manager('onepassword'), io).load();
  const clock = vi.spyOn(monotonic, 'now').mockReturnValue(start + 5500);
  const sign = LedgerSigningKey.prototype.sign;
  const signing = vi.spyOn(LedgerSigningKey.prototype, 'sign').mockImplementation(async function (this: LedgerSigningKey, bytes, options) {
    const result = await sign.call(this, bytes, options); clock.mockReturnValue(start + 6500); return result;
  });
  try { await expect(handle.sign(Buffer.from('finishes late'))).rejects.toMatchObject({ reason: 'source-timed-out' }); }
  finally { signing.mockRestore(); clock.mockRestore(); await handle.dispose(); }
});
