// T01: the transit provider signs the same exact bytes and PAE used by software signers.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verify } from 'node:crypto';
import { transitHttpsFixture } from '../../fixtures/effects/transit-https.js';
import { transitSignerProvider, TRANSIT_UNSAFE_ENV } from '../../../src/effects/transit-signer.js';
import { signVerifiedBytes, signVerifiedPae } from '../../../src/effects/keys.js';
import { EffectLedger, initLedgerKeyring, recordIntent } from '../../../src/effects/ledger.js';
import { writeCheckpoint } from '../../../src/effects/checkpoint.js';
import { verifyLedger } from '../../../src/effects/verify.js';
import { harness, comment, scope, type Harness } from '../../unit/effects/helpers.js';
let fixture: Awaited<ReturnType<typeof transitHttpsFixture>>, h: Harness;
beforeEach(async () => { for (const name of TRANSIT_UNSAFE_ENV) vi.stubEnv(name, undefined); fixture = await transitHttpsFixture(); h = harness(); });
afterEach(async () => { await fixture.close(); h.cleanup(); vi.unstubAllEnvs(); });
const provider = () => transitSignerProvider(fixture.provider, { env: {}, readCa: async () => fixture.ca, readInput: fixture.readInput });
it('T01 exact raw byte and PAE conformance, verified after the server stops', async () => {
  const handle = await provider().load();
  const vectors = [Buffer.alloc(0), Buffer.from([0, 1, 255, 13, 10]), Buffer.from('é\n雪\u0000')];
  const proofs: Array<{ bytes: Buffer; sig: string }> = [];
  try {
    for (const bytes of vectors) {
      proofs.push({ bytes, sig: await signVerifiedBytes(handle, bytes, handle) });
      const purpose = 'application/vnd.aiwg.approval.v1+json';
      const pae = Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(purpose)} ${purpose} ${bytes.length} `), bytes]);
      proofs.push({ bytes: pae, sig: await signVerifiedPae(handle, purpose, bytes, handle) });
    }
  } finally { await handle.dispose(); }
  expect(fixture.inputs).toEqual(proofs.map(proof => proof.bytes));
  await fixture.stop();
  for (const proof of proofs) expect(verify(null, proof.bytes, fixture.publicKey, Buffer.from(proof.sig, 'base64'))).toBe(true);
  expect(fixture.operations.filter(op => op.includes('/sign/'))).toHaveLength(6);
});
it('initializes, appends and checkpoints through transit, then verifies offline', async () => {
  const ledger = new EffectLedger({ projectDir: h.dir, scope, writer: 'transit-conformance', signerProvider: provider(), sink: h.sink, clock: h.clock.read });
  await initLedgerKeyring(ledger); await recordIntent(ledger, comment()); await writeCheckpoint(ledger);
  await fixture.stop();
  expect((await verifyLedger(ledger)).ok).toBe(true);
  expect(fixture.operations.every(op => /^(POST \/v1\/(auth\/(approle\/login|token\/revoke-self)|transit\/sign\/ledger)|GET \/v1\/transit\/keys\/ledger)$/.test(op))).toBe(true);
});
