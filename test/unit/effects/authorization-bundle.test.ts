// Offline proof verification and export against the existing ledger and checkpoint mechanism.
import { rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson } from '../../../src/security/artifact-trust.js';
import { exportAuthorizationBundle, verifyAuthorizationBundle } from '../../../src/effects/authorization-bundle.js';
import type { AuthorizationBundle } from '../../../src/effects/authorization-bundle-types.js';
import { effectId, payloadDigest } from '../../../src/effects/identity.js';
import { LedgerSigningKey, signVerifiedPae, staticKeyProvider } from '../../../src/effects/keys.js';
import { rotateKey } from '../../../src/effects/ledger.js';
import { keyringDigest, rotateKeyring } from '../../../src/effects/keyring.js';
import { decodeSegmentLine, signSegmentLine, statementFor } from '../../../src/effects/records.js';
import { CHECKPOINT_PAYLOAD_TYPE } from '../../../src/effects/types.js';
import { checkpointBody } from '../../../src/effects/verify.js';
import { writeCheckpoint } from '../../../src/effects/checkpoint.js';
import { recordAuthorizationGrant } from '../../../src/effects/authorization-store.js';
import { recordHitlAuthorization } from '../../../src/policy/hitl-receipt.js';
import { authorizationRoot, installAuthorizationRoot, signedRoot } from '../../fixtures/effects/authorization-trust.js';
import { bundleFixture } from '../../fixtures/effects/build-bundle-fixtures.js';
import { harness, testKey, type Harness } from './helpers.js';

const at = '2026-09-24T10:00:02Z';
const cleanups: Harness[] = [];
afterEach(() => { vi.unstubAllGlobals(); for (const h of cleanups.splice(0)) h.cleanup(); });
const verify = (b: AuthorizationBundle, time = at) => verifyAuthorizationBundle(b, b.trustRoot, time);
const decoded = (b: AuthorizationBundle) => {
  const value = decodeSegmentLine(JSON.stringify(b.inclusion.segments[0].lines[0]));
  if ('failure' in value) throw new Error(value.failure);
  return value;
};
async function reanchor(bundle: AuthorizationBundle, label = 'a') {
  const key = new LedgerSigningKey(testKey(label));
  bundle.checkpoint.writers = bundle.inclusion.segments.map(s => ({ writer: s.writer,
    segment: `segments/${s.writer}.jsonl`, count: s.lines.length, headHash: s.lines.at(-1)!.recordHash }));
  bundle.checkpoint.root = payloadDigest(canonicalJson(bundle.checkpoint.writers));
  bundle.checkpoint.signatures = [{ keyid: key.keyid,
    sig: await signVerifiedPae(key, CHECKPOINT_PAYLOAD_TYPE, Buffer.from(canonicalJson(checkpointBody(bundle.checkpoint))), key) }];
}

describe('offline authorization bundles', () => {
  it('verifies a dual-signed rotation anchored by the successor in the pinned root', async () => {
    const b = (await bundleFixture()); const a = new LedgerSigningKey(testKey('a')), successor = new LedgerSigningKey(testKey('b'));
    b.keyring = (await rotateKeyring(b.keyring, a, successor, '2026-09-24T09:00:00Z'));
    const p = decoded(b).statement.predicate;
    const g = p.authorizationGrant!;
    if (g.apiVersion !== 'authorization-grant.aiwg.io/v2') throw new Error('v2 fixture required');
    g.keyId = successor.keyid; g.signer.keyId = successor.keyid;
    p.payloadDigest = payloadDigest(canonicalJson(g));
    const line = (await signSegmentLine(statementFor(p), successor));
    b.inclusion.segments[0].lines = [line]; b.grantRecordHash = line.recordHash;
    const principal = b.trustRoot.signed.identities.find(i => i.id === g.signer.principal)!;
    if (principal.kind !== 'public-key') throw new Error('public key fixture required');
    principal.publicKey = successor.publicKey; signedRoot(b.trustRoot);
    b.checkpoint.keyringDigest = keyringDigest(b.keyring); (await reanchor(b, 'b'));
    expect(verify(b)).toMatchObject({ exitCode: 0 });
    b.keyring.rotations[0].signatures[0].sig = Buffer.alloc(64).toString('base64');
    expect(verify(b)).toMatchObject({ reason: 'KEYRING_MISMATCH' });
  });
  it('verifies a complete grant envelope and nested delegation with no network', async () => {
    vi.stubGlobal('fetch', () => { throw new Error('network forbidden'); });
    const b = (await bundleFixture());
    const parent = structuredClone(b.trustRoot.signed.delegations[0]);
    parent.id = 'parent'; b.trustRoot.signed.delegations.unshift(parent);
    b.trustRoot.signed.delegations[1].parent = parent.id; signedRoot(b.trustRoot);
    expect(verify(b)).toMatchObject({ status: 'verified', exitCode: 0, reason: 'VERIFIED', tier: 'standard' });
  });

  it.each(['payload', 'signature', 'head', 'checkpoint', 'omission'] as const)('rejects %s tampering', async change => {
    const b = (await bundleFixture()); const line = b.inclusion.segments[0].lines[0];
    if (change === 'payload') line.envelope.payload = Buffer.from('{}').toString('base64');
    if (change === 'signature') line.envelope.signatures[0].sig = Buffer.alloc(64).toString('base64');
    if (change === 'head') line.recordHash = payloadDigest('changed');
    if (change === 'checkpoint') b.checkpoint.signatures[0].sig = Buffer.alloc(64).toString('base64');
    if (change === 'omission') b.inclusion.segments[0].lines.pop();
    expect(verify(b).exitCode).not.toBe(0);
  });

  it('uses distinct reasons for expiry, revocation, delegation scope and compromised keys', async () => {
    const expired = (await bundleFixture());
    expect(verify(expired, '2026-09-25T10:00:00Z')).toMatchObject({ exitCode: 23, reason: 'GRANT_TIME_WINDOW' });
    expect(verify(expired, '2026-09-26T10:00:00Z')).toMatchObject({ exitCode: 23, reason: 'GRANT_TIME_WINDOW' });
    const revoked = (await bundleFixture()); const p = decoded(revoked).statement.predicate;
    const grant = p.authorizationGrant!;
    p.seq = 1; p.prev = revoked.grantRecordHash;
    p.authorizationGrant = { ...grant, grantId: 'revocation', revokes: grant.grantId,
      revocation: { state: 'revoked', revokedAt: p.recordedAt, decisionEventId: payloadDigest('human revocation') } };
    // Reuse identity helpers rather than a parallel record format.
    const identity = { kind: p.kind, target: 'x-authorization-grant:revocation', context: { grantId: 'revocation' } };
    Object.assign(p, identity);
    p.payloadDigest = payloadDigest(canonicalJson(p.authorizationGrant));
    p.effectId = effectId({ scope: p.scope, ...identity });
    revoked.inclusion.segments[0].lines.push((await signSegmentLine(statementFor(p), new LedgerSigningKey(testKey('a')))));
    (await reanchor(revoked));
    expect(verify(revoked)).toMatchObject({ exitCode: 24, reason: 'GRANT_REVOKED' });
    revoked.inclusion.segments[0].lines.pop();
    expect(verify(revoked).exitCode).not.toBe(0);
    const scope = (await bundleFixture()); scope.trustRoot.signed.delegations[0].authorizationScope!.resources = ['other/*']; signedRoot(scope.trustRoot);
    expect(verify(scope)).toMatchObject({ exitCode: 29, reason: 'SIGNER_OUTSIDE_SCOPE' });
    const key = (await bundleFixture()); key.trustRoot.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', identityId: 'operator@example.test',
      keyId: new LedgerSigningKey(testKey('a')).keyid, effectiveAt: at, compromisedFrom: grant.createdAt,
      reason: 'Synthetic compromise', scope: key.trustRoot.signed.root.scope }); signedRoot(key.trustRoot);
    expect(verify(key)).toMatchObject({ exitCode: 24, reason: 'KEY_REVOKED' });
  });

  it('rejects substituted roots, missing proofs, time rollback and stale checkpoints', async () => {
    const b = (await bundleFixture()); const pin = structuredClone(b.trustRoot); b.trustRoot.signed.version++;
    expect(verifyAuthorizationBundle(b, pin, at)).toMatchObject({ reason: 'TRUST_ROOT_MISMATCH', exitCode: 26 });
    expect(verifyAuthorizationBundle({}, pin, at)).toMatchObject({ exitCode: 27 });
    expect(verifyAuthorizationBundle(undefined, pin, at)).toMatchObject({ exitCode: 27 });
    expect(verifyAuthorizationBundle({ rootVersion: Infinity }, pin, at)).toMatchObject({ exitCode: 27 });
    expect(verify((await bundleFixture()), '2026-09-24T10:00:00Z')).toMatchObject({ reason: 'CHECKPOINT_FROM_FUTURE' });
    const stale = (await bundleFixture()); stale.trustRoot.signed.policy.maxFreezeSeconds = 1; signedRoot(stale.trustRoot);
    expect(verify(stale, '2026-09-24T10:00:03Z')).toMatchObject({ reason: 'CHECKPOINT_FRESHNESS' });
  });

  it('exports an existing checkpoint, then verifies after the ledger is removed', async () => {
    const h = harness(); cleanups.push(h); const ledger = h.ledger();
    await installAuthorizationRoot(h.dir, authorizationRoot(), ledger.now());
    const grant = decoded((await bundleFixture())).statement.predicate.authorizationGrant!;
    await recordAuthorizationGrant(ledger, grant);
    await expect(exportAuthorizationBundle(ledger, { grant: grant.grantId })).rejects.toThrow('Checkpoint');
    await writeCheckpoint(ledger);
    // Checkpoints omit empty writer files; an interrupted first append need not block export.
    await writeFile(join(ledger.paths().segments, 'empty.jsonl'), '', { mode: 0o600 });
    const bundle = await exportAuthorizationBundle(ledger, { grant: grant.grantId });
    await rm(ledger.paths().root, { recursive: true });
    expect(verify(bundle)).toMatchObject({ exitCode: 0 });
  });

  it('exports exact checkpointed HITL receipt bytes and rejects substituted bytes', async () => {
    const h = harness(); cleanups.push(h); const ledger = h.ledger();
    const root = authorizationRoot();
    const receiptKey = new LedgerSigningKey(testKey('b'));
    root.signed.identities.push({ id: 'receipt-signer', independenceGroup: 'receipt', kind: 'public-key',
      algorithm: 'ed25519', publicKey: receiptKey.publicKey });
    await installAuthorizationRoot(h.dir, root, ledger.now());
    const grant = decoded((await bundleFixture())).statement.predicate.authorizationGrant!;
    grant.scope = { categories: ['docs.edit'], targets: ['repo:example/repo', `workspace:${h.dir}`],
      environments: ['development'], resources: ['docs/**'], verbs: ['edit'] };
    grant.constraints.conditions = [];
    await recordAuthorizationGrant(ledger, grant);
    h.clock.advance(1000); await rotateKey(ledger, staticKeyProvider(testKey('b')));
    const receiptLedger = h.ledger({ key: 'b' });
    const receipt = await recordHitlAuthorization(receiptLedger, { category: 'docs.edit', repo: 'example/repo',
      environment: 'development', resources: ['docs/example.md'], reversible: true, impact: 'low' },
    { now: ledger.now(), layers: [] });
    expect(receipt.resolution.decision).toBe('auto-authorized');
    h.clock.advance(1000); await rotateKey(receiptLedger, staticKeyProvider(testKey('c')));
    const checkpointLedger = h.ledger({ key: 'c' });
    await writeCheckpoint(checkpointLedger);
    const digest = payloadDigest(await readFile(receipt.file));
    const bundle = await exportAuthorizationBundle(checkpointLedger, { receipt: digest });
    expect(verify(bundle)).toMatchObject({ exitCode: 0 });
    const revoked = structuredClone(bundle);
    revoked.trustRoot.signed.version++; revoked.rootVersion++;
    revoked.trustRoot.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1',
      identityId: 'receipt-signer', keyId: receiptKey.keyid, effectiveAt: at,
      compromisedFrom: '2026-09-24T10:00:01Z', reason: 'Synthetic receipt signer compromise', scope: root.signed.root.scope });
    signedRoot(revoked.trustRoot);
    expect(verify(revoked)).toMatchObject({ exitCode: 24, reason: 'KEY_REVOKED' });
    bundle.receipt!.bytes = Buffer.from('{}').toString('base64');
    expect(verify(bundle).exitCode).not.toBe(0);
  });
});

