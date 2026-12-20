// T09: real v259 broker bytes are a prefilter fixture, never TPM qualification.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { inspectSystemdCredential, parseTpmProfile, type TpmSource } from '../../../src/effects/key-source-tpm.js';
import { keySourceProvider } from '../../../src/effects/key-sources.js';
import { base, inputs, secret } from '../../fixtures/effects/key-source-inputs.js';
const fixture = () => readFileSync(new URL('../../fixtures/effects/systemd259-broker.cred', import.meta.url));
function source(bytes: Buffer): TpmSource {
  return { ...base, kind: 'tpm-credential', blobPath: '/private/fixture.cred', blobDigest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    name: 'fixture', uid: 1000, toolRef: 'systemd-creds', parsedProfile: { profileId: 'systemd259-user-host-tpm2-pcr7-sha256.v1',
      sealId: 'ef4ac136-79a9-480e-a7db-68897f9f165d', scopeFlags: '7', seal: 'host+tpm2', scope: 'user', pcrBank: 'sha256', pcrMask: '128' } };
}
function ioFor(bytes: Buffer) {
  const io = { ...inputs(), accountUid: () => 1000, readBlob: vi.fn(async () => Buffer.from(bytes)) };
  io.run = vi.fn(async () => Buffer.from(secret));
  return io;
}
function altered(change: (bytes: Buffer) => void) {
  const bytes = Buffer.from(fixture().toString().replace(/\s/g, ''), 'base64'); bytes.writeBigUInt64LE(128n, 48); change(bytes);
  return Buffer.from(bytes.toString('base64'));
}
it('observes the actual broker seal, scope and PCR mismatch without inventing a header UID', () => {
  expect(inspectSystemdCredential(fixture())).toEqual({ sealId: 'ef4ac136-79a9-480e-a7db-68897f9f165d',
    pcrMask: '0', pcrBank: 11, primaryAlgorithm: 35, scopeFlags: '7' });
  expect(() => parseTpmProfile(fixture())).toThrow('unsupported-profile');
});
it('refuses the actual broker default before unseal, despite a configured conforming profile', async () => {
  const bytes = fixture(), io = ioFor(bytes);
  await expect(keySourceProvider(source(bytes), io).load()).rejects.toMatchObject({ reason: 'source-unsupported-profile' });
  expect(io.run).not.toHaveBeenCalled();
  expect((await io.readBlob.mock.results[0].value).every(b => b === 0)).toBe(true);
});
it('uses fixed UID/name decrypt argv and bounded stdin/stdout for a synthetic framing-only positive', async () => {
  // Altering the PCR header invalidates authentication. Only a fake decrypt consumes this vector.
  const bytes = altered(b => b.writeBigUInt64LE(128n, 48)), io = ioFor(bytes);
  const handle = await keySourceProvider(source(bytes), io).load();
  try {
    expect(io.run).toHaveBeenCalledTimes(1);
    const command = vi.mocked(io.run).mock.calls[0][0];
    expect(command.args).toEqual(['--user', '--uid=1000', '--name=fixture', '--refuse-null', '--newline=no', '--no-ask-password', 'decrypt', '-', '-']);
    expect(command.maxBytes).toBe(65); expect(command.timeoutMs).toBeLessThanOrEqual(2000);
    expect(command.stdin?.every(b => b === 0)).toBe(true); expect(handle.publicKey).toBe(base.publicSpkiDer);
  } finally { await handle.dispose(); }
});
it.each(['uid', 'digest', 'profile', 'seal', 'pcr', 'bank', 'flags', 'primary', 'truncated', 'size', 'iv', 'padding', 'base64'])('refuses %s before helper dispatch', async mode => {
  let bytes = altered(b => b.writeBigUInt64LE(128n, 48));
  if (mode === 'seal') bytes = altered(b => b[0] ^= 1);
  if (mode === 'pcr') bytes = fixture();
  if (mode === 'bank') bytes = altered(b => b.writeUInt16LE(4, 56));
  if (mode === 'flags') bytes = altered(b => b.writeBigUInt64LE(3n, 344));
  if (mode === 'primary') bytes = altered(b => b.writeUInt16LE(0x7777, 58));
  if (mode === 'truncated') bytes = bytes.subarray(0, 80);
  if (mode === 'size') bytes = altered(b => b.writeUInt32LE(0xffffffff, 60));
  if (mode === 'iv') bytes = altered(b => b.writeUInt32LE(8, 24));
  if (mode === 'padding') bytes = altered(b => b[44] = 1);
  if (mode === 'base64') bytes = Buffer.from('not!base64');
  const provider = source(bytes), io = ioFor(bytes);
  if (mode === 'uid') provider.uid++;
  if (mode === 'digest') provider.blobDigest = `sha256:${'0'.repeat(64)}`;
  if (mode === 'profile') (provider.parsedProfile as any).pcrMask = '0';
  await expect(keySourceProvider(provider, io).load()).rejects.toThrow();
  expect(io.run).not.toHaveBeenCalled();
});
it('reports authenticated decrypt refusal as unseal-failed and never falls back', async () => {
  const bytes = altered(b => b.writeBigUInt64LE(128n, 48)), io = ioFor(bytes);
  const { sourceFailure } = await import('../../../src/effects/key-source-errors.js');
  io.run = vi.fn(async () => { throw sourceFailure('manager-refused'); });
  await expect(keySourceProvider(source(bytes), io).load()).rejects.toMatchObject({ reason: 'source-unseal-failed' });
  expect(io.run).toHaveBeenCalledTimes(1);
});
it('wipes decrypted output when protected state changes during unseal', async () => {
  const bytes = altered(b => b.writeBigUInt64LE(128n, 48)), io = ioFor(bytes), plaintext = Buffer.from(secret);
  let changed = false;
  io.preflight = vi.fn(async () => { if (changed) throw new Error('protected state changed'); });
  io.run = vi.fn(async () => { changed = true; return plaintext; });
  await expect(keySourceProvider(source(bytes), io).load()).rejects.toMatchObject({ reason: 'source-configuration' });
  expect(plaintext.every(byte => byte === 0)).toBe(true);
});
