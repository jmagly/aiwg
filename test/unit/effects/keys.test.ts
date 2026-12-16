import { accountSigningProvider } from '../../helpers/account-signing.js';
import { accountContext } from '../../../src/effects/host-registry/account-context.mjs';
/**
 * Ledger key providers: the host secret service through the configurable
 * credential store, the test-only environment key, and key-material
 * containment. Offline only: native helpers are replaced by a recorded runner.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { FileSecretStore, MemorySecretStore, type CommandRunner } from '../../../src/auth/credential-store.js';
import {
  DEFAULT_LEDGER_KEY_SERVICE,
  EffectLedgerError,
  LedgerSigningKey,
  credentialStoreKeyProvider,
  generateLedgerKeySecret,
} from '../../../src/effects/index.js';
import { keyStoreError } from '../../../src/effects/keys.js';
import { testKey, testKeySeedHex } from './helpers.js';

describe('ledger key providers', () => {
  it('EFF-KEY-01 the credential-store provider reads the dedicated ledger identity from the native helper', async () => {
    const seed = testKeySeedHex('native');
    const run = vi.fn<CommandRunner>().mockResolvedValue({ stdout: `${seed}\n`, stderr: '', exitCode: 0 });
    const key = await credentialStoreKeyProvider({ account: 'ledger/local/example-repo', platform: 'linux', runner: run }).load();
    expect(run.mock.calls.map(([command, args]) => [command, args])).toEqual([
      ['secret-tool', ['lookup', 'service', DEFAULT_LEDGER_KEY_SERVICE, 'account', 'ledger/local/example-repo']],
    ]);
    expect(key.keyid).toBe(new LedgerSigningKey(testKey('native')).keyid);
    expect(DEFAULT_LEDGER_KEY_SERVICE).not.toBe('releases.aiwg.io');
  });

  it('EFF-KEY-02 a missing key fails closed unless provisioning is requested, and provisioning is stable', async () => {
    const store = new MemorySecretStore();
    await expect(credentialStoreKeyProvider({ account: 'ledger/a', store }).load()).rejects.toMatchObject({ code: 'key-unavailable' });
    const first = await credentialStoreKeyProvider({ account: 'ledger/a', store, provisionIfMissing: true }).load();
    const second = await credentialStoreKeyProvider({ account: 'ledger/a', store }).load();
    expect(second.keyid).toBe(first.keyid);
  });

  it('EFF-KEY-02a the file provider names the key file and the cause, never the secret service or the key', async () => {
    const root = mkdtempSync(join(tmpdir(), 'aiwg-key-file-'));
    try {
      const file = join(root, 'ledger.key');
      const load = () => credentialStoreKeyProvider({ account: 'ledger/a', store: new FileSecretStore(file, true) }).load().then(() => '', error => `${error.code}: ${error.message}`);
      expect(await load()).toBe(`key-unavailable: Effect ledger key file ${JSON.stringify(file)} does not exist or is empty; restore it, or for a new ledger run aiwg effect keys init`);
      const secret = testKeySeedHex('file');
      writeFileSync(file, secret, { mode: 0o600 });
      expect(await load()).toBe('');
      if (process.platform !== 'win32') {
        chmodSync(file, 0o644);
        const refused = await load();
        expect(refused).toContain(JSON.stringify(file));
        expect(refused).toContain('mode 0600');
        expect(refused).not.toMatch(/secret service/);
        expect(refused).not.toContain(secret);
      }
      rmSync(file); mkdirSync(file);
      expect(await load()).toContain('must be a regular file');
      const store = new FileSecretStore(file, true);
      expect(keyStoreError(store, 'store', Object.assign(new Error(secret), { code: 'EACCES' })).message).toBe(`Effect ledger key file ${JSON.stringify(file)} could not be written (EACCES)`);
      expect(keyStoreError(store, 'read', Object.assign(new Error(secret), { code: secret })).message).not.toContain(secret);
      expect(keyStoreError(new MemorySecretStore(), 'read').message).toBe('Effect ledger key could not be read from the host secret service');
      // A bare `keys init` creates the delivery key, so the hint names the ledger that failed.
      rmSync(file, { recursive: true });
      const approvals = await credentialStoreKeyProvider({ account: 'ledger/a', store: new FileSecretStore(file, true), subsystem: 'custom' }).load().then(() => '', error => error.message);
      expect(approvals).toMatch(/for a new ledger run aiwg effect keys init --subsystem custom$/);
      expect(keyStoreError(new MemorySecretStore(), 'missing', undefined, 'custom').message).toMatch(/run aiwg effect keys init --subsystem custom$/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('EFF-KEY-03 helper failures and malformed material surface fixed messages that never echo the secret', async () => {
    const secret = 'not-a-key-0123456789abcdef-canary';
    const unreadable = vi.fn<CommandRunner>().mockResolvedValue({ stdout: secret, stderr: secret, exitCode: 9 });
    const malformed = vi.fn<CommandRunner>().mockResolvedValue({ stdout: secret, stderr: '', exitCode: 0 });
    for (const runner of [unreadable, malformed]) {
      const error = await credentialStoreKeyProvider({ account: 'ledger/a', platform: 'linux', runner }).load().then(() => null, (caught: unknown) => caught);
      expect(error).toBeInstanceOf(EffectLedgerError);
      expect(JSON.stringify(error)).not.toContain(secret);
      expect((error as Error).message).not.toContain(secret);
    }
  });

  it('EFF-KEY-04 the synthetic key requires a directly supplied account context', async () => {
    const seed = testKeySeedHex('env');
    await expect(accountSigningProvider(undefined, seed).load()).rejects.toMatchObject({ code: 'key-unavailable' });
    await expect(accountSigningProvider(accountContext()).load()).rejects.toMatchObject({ code: 'key-unavailable' });
    const key = await accountSigningProvider(accountContext(), seed).load();
    expect(key.keyid).toBe(new LedgerSigningKey(testKey('env')).keyid);
    expect((await accountSigningProvider(accountContext(), generateLedgerKeySecret()).load()).keyid).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it('EFF-KEY-05 a signing key serializes and inspects as public material only', () => {
    const key = new LedgerSigningKey(testKey('contain'));
    const text = `${JSON.stringify(key)} ${inspect(key)} ${String(Object.keys(key))}`;
    expect(text).not.toContain(testKeySeedHex('contain'));
    expect(text).not.toMatch(/PRIVATE KEY|MC4CAQAwBQYDK2Vw/);
    expect(JSON.parse(JSON.stringify(key))).toEqual({ keyid: key.keyid, publicKey: key.publicKey });
    expect(() => new LedgerSigningKey(testKey('contain') as never).signPae('x', Buffer.from('y'))).not.toThrow();
    const signature = Buffer.from(key.signPae('x', Buffer.from('y')), 'base64');
    const publicKey = createPublicKey(testKey('contain'));
    expect(verify(null, Buffer.from('DSSEv1 1 x 1 y'), publicKey, signature)).toBe(true);
    expect(verify(null, Buffer.from('DSSEv1 1 x 1 z'), publicKey, signature)).toBe(false);
  });
});
