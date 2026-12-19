// Capture preparation can inspect public routine identity but cannot acquire or exercise signing authority.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { withCapturePreparation } from '../../../../src/policy/authorization-prepare-context.js';
import { LedgerSigningKey, signVerifiedBytes, type LedgerSigner } from '../../../../src/effects/keys.js';
import { createGenesisKeyring, rotateKeyring } from '../../../../src/effects/keyring.js';
import { writeCheckpoint } from '../../../../src/effects/checkpoint.js';
import { memoryCheckpointSink } from '../../../../src/effects/checkpoint-sinks.js';
import { recordIntent } from '../../../../src/effects/ledger.js';
import { effectSession, openLedger } from '../../../../src/effects/host.js';
import { selectedProvider } from '../../../../src/effects/host-registry/selection.js';
import { signCanonicalDocument, signDsseEnvelope } from '../../../../src/security/signing.js';
import { testKey, comment } from '../helpers.js';
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>;
beforeEach(async () => { h = await strictEnrollmentFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
const prepare = <T>(run: () => Promise<T>) => withCapturePreparation(h.workspace, {
  registry: h.registry, project: h.registry.projects[0], digest: 'prospective', root: h.root,
}, run);
function signer(key: LedgerSigningKey): LedgerSigner {
  return { ...key, algorithm: key.algorithm, interaction: key.interaction, maxMessageBytes: key.maxMessageBytes,
    keyid: key.keyid, publicKey: key.publicKey, sign: vi.fn(bytes => key.sign(bytes)), dispose: vi.fn(async () => {}) };
}
it('checkpoint refuses at the common boundary with zero signer calls', async () => {
  await recordIntent(h.ledger, comment());
  const key = signer(h.routineKey); h.ledger.useSignerProvider({ name: 'probe', load: async () => key });
  const sink = memoryCheckpointSink();
  await expect(prepare(() => writeCheckpoint(h.ledger, { sink }))).rejects.toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
  expect(key.sign).not.toHaveBeenCalled(); expect(sink.published).toEqual([]);
});
it('rotation refuses at the common boundary with zero signatures from either key', async () => {
  const prior = signer(h.routineKey), next = signer(new LedgerSigningKey(testKey('b')));
  const ring = createGenesisKeyring(h.ledger.scope, prior, new Date(Date.now() - 2000).toISOString());
  const before = readFileSync(h.ledger.paths().keyring);
  await expect(prepare(() => rotateKeyring(ring, prior, next, h.ledger.now()))).rejects.toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
  expect(prior.sign).not.toHaveBeenCalled(); expect(next.sign).not.toHaveBeenCalled();
  expect(readFileSync(h.ledger.paths().keyring)).toEqual(before);
});
it('prospective context permits identity reads and refuses direct provider acquisition', async () => {
  const session = await effectSession(h.workspace, 'custom'), ledger = openLedger(session);
  await prepare(async () => {
    expect(await ledger.signerIdentity()).toEqual({ keyid: h.routineKey.keyid, publicKey: h.routineKey.publicKey });
    await expect(selectedProvider(session)).rejects.toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
    await expect(ledger.signer()).rejects.toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
  });
});
it('software, DSSE, canonical and opaque signing all refuse under preparation', async () => {
  const opaque = signer(h.routineKey), pem = testKey('a').export({ type: 'pkcs8', format: 'pem' }).toString();
  await prepare(async () => {
    await expect(signVerifiedBytes(opaque, Buffer.from('probe'), opaque)).rejects.toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
    expect(opaque.sign).not.toHaveBeenCalled();
    await expect(h.routineKey.sign(Buffer.from('probe'))).rejects.toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
    expect(() => h.routineKey.signPae('probe', Buffer.from('probe'))).toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
    expect(() => signDsseEnvelope('probe', Buffer.from('probe'), pem)).toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
    expect(() => signCanonicalDocument({ probe: true }, pem)).toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
  });
});
it('an already loaded transit handle refuses before any signing request', async () => {
  const { transitHttpsFixture } = await import('../../../fixtures/effects/transit-https.js');
  const { transitSignerProvider } = await import('../../../../src/effects/transit-signer.js');
  const fixture = await transitHttpsFixture();
  const handle = await transitSignerProvider(fixture.provider, { readCa: async () => fixture.ca, readInput: fixture.readInput, env: {} }).load();
  try {
    await expect(prepare(() => handle.sign(Buffer.from('probe')))).rejects.toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
    expect(fixture.signBodies).toEqual([]);
  } finally { await handle.dispose(); await fixture.close(); }
});
