// Prefix validation must run before handing untrusted DER to the crypto decoder.
import { createPrivateKey } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { parseExportedKey } from '../../../src/effects/key-sources.js';
import { secret, publicSpkiDer } from '../../fixtures/effects/key-source-inputs.js';
vi.mock('node:crypto', async importOriginal => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, createPrivateKey: vi.fn(actual.createPrivateKey) };
});
afterEach(() => vi.clearAllMocks());
it('E1 rejects a non-Ed25519 PKCS#8 prefix before calling the decoder', () => {
  expect(parseExportedKey(Buffer.from(secret), publicSpkiDer).publicKey).toBe(publicSpkiDer);
  vi.mocked(createPrivateKey).mockClear();
  const der = Buffer.from(secret, 'base64'); der[11] = 0x6f;
  const bytes = Buffer.from(der.toString('base64'));
  expect(() => parseExportedKey(bytes, publicSpkiDer)).toThrow('malformed');
  expect(createPrivateKey).not.toHaveBeenCalled();
  expect(bytes.every(b => b === 0)).toBe(true);
});
