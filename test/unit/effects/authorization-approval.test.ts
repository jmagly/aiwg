// Compact proof decoding, independent signatures and reader-only version rollout.
import { describe, expect, it } from 'vitest';
import { canonicalJson, dssePae } from '../../../src/security/artifact-trust.js';
import { approvalProofFailure, APPROVAL_PAYLOAD_TYPE } from '../../../src/effects/authorization-approval.js';
import type { AuthorizationGrantV3 } from '../../../src/effects/authorization-grant.js';
import { grantDelegationFailure } from '../../../src/effects/authorization-trust.js';
import { isEffectSchemaValid } from '../../../src/effects/schema.js';
import { decodeSegmentLine, signSegmentLine } from '../../../src/effects/records.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { verifyAuthorizationBundle } from '../../../src/effects/authorization-bundle-verifier.js';
import { fixtureProof, fixtureReplace, fixtureStatement, strictAt, strictBundleFixture } from '../../fixtures/effects/strict-approval.js';
import { testKey } from './helpers.js';
import { bundleFixture } from '../../fixtures/effects/build-bundle-fixtures.js';
import { signedRoot } from '../../fixtures/effects/authorization-trust.js';

const policy = { approvalPolicy: 'strict-independent' as const, workspace: '/synthetic/workspace' };
async function fixture() {
  const b = await strictBundleFixture(), s = fixtureStatement(b);
  const g = s.predicate.authorizationGrant as AuthorizationGrantV3;
  const routine = b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid;
  return { b, s, g, routine, failure: () => approvalProofFailure(b.trustRoot, g, routine, strictAt) };
}
describe('compact approval reader', () => {
  it('compiles closed new schemas in strict Ajv 2020 and verifies mixed complete prefixes offline', async () => {
    const { b, s, g, failure } = await fixture();
    expect(isEffectSchemaValid('authorizationGrantV3', g)).toBe(true);
    expect(isEffectSchemaValid('recordV2', s)).toBe(true);
    expect(isEffectSchemaValid('authorizationBundleV2', b)).toBe(true);
    expect(isEffectSchemaValid('authorizationGrantV2', g)).toBe(false);
    expect(failure()).toBeNull();
    expect(dssePae(APPROVAL_PAYLOAD_TYPE, Buffer.from(g.approvalProof.payload, 'base64')).length).toBeLessThanOrEqual(1024);
    expect(verifyAuthorizationBundle(b, structuredClone(b.trustRoot), strictAt, policy)).toMatchObject({ status: 'verified' });
    for (const [name, value] of [['authorizationGrantV3', g], ['authorizationApproval', g.approvalProof],
      ['authorizationBundleV2', b], ['recordV2', s]] as const) {
      expect(isEffectSchemaValid(name, { ...value, unexpected: true })).toBe(false);
    }
    expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt).reason).toBe('VERIFIER_STRICT_POLICY_REQUIRED');
  });
  it.each(['digest', 'routine', 'workspace', 'time-before', 'time-after', 'nonce', 'extra', 'noncanonical', 'size', 'signature', 'key', 'padding', 'utf8', 'duplicate', 'drop', 'envelope-extra', 'signature-extra', 'multiple-signatures', 'type'])(
    'refuses %s proof mutation even with a valid new outer signature', async change => {
      const { b, s, g, routine, failure } = await fixture();
      if (change === 'digest') fixtureProof(g, routine, { grantDigest: `sha256:${'0'.repeat(64)}` });
      if (change === 'routine') fixtureProof(g, `sha256:${'0'.repeat(64)}`);
      if (change === 'workspace') fixtureProof(g, routine, { workspaceDigest: `sha256:${'0'.repeat(64)}` });
      if (change === 'time-before') fixtureProof(g, routine, { signedAt: '2026-09-24T09:59:59Z' });
      if (change === 'time-after') fixtureProof(g, routine, { signedAt: '2026-09-24T10:00:03Z' });
      if (change === 'nonce') fixtureProof(g, routine, { nonce: Buffer.alloc(31).toString('base64') });
      if (change === 'extra') fixtureProof(g, routine, { publicKey: 'embedded-key' });
      if (change === 'noncanonical') fixtureProof(g, routine, {}, p => JSON.stringify(p));
      if (change === 'size') fixtureProof(g, routine, { signedAt: `2026-09-24T10:00:00.${'0'.repeat(550)}Z` });
      if (change === 'signature') g.approvalProof.signatures[0].sig = Buffer.alloc(64).toString('base64');
      if (change === 'key') g.approvalProof.signatures[0].keyid = routine;
      if (change === 'padding') g.approvalProof.payload = g.approvalProof.payload.replace(/=+$/, '');
      if (change === 'utf8') g.approvalProof.payload = Buffer.from([0xff]).toString('base64');
      if (change === 'duplicate') g.approvalProof.payload = Buffer.from('{"nonce":"a","nonce":"b"}').toString('base64');
      if (change === 'drop') delete (g as Partial<AuthorizationGrantV3>).approvalProof;
      if (change === 'envelope-extra') Object.assign(g.approvalProof, { publicKey: 'embedded' });
      if (change === 'signature-extra') Object.assign(g.approvalProof.signatures[0], { publicKey: 'embedded' });
      if (change === 'multiple-signatures') g.approvalProof.signatures.push(g.approvalProof.signatures[0]);
      if (change === 'type') g.approvalProof.payloadType = 'application/other';
      expect(failure()).not.toBeNull();
      if (change === 'size') expect(failure()).toBe('approval-proof-size');
      fixtureReplace(b, s);
      expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy).exitCode).not.toBe(0);
    });
  it.each(['principal', 'tier', 'delegation', 'key', 'createdAt'])('rejects wrong grant %s with a valid proof', async change => {
    const { b, g, routine } = await fixture();
    if (change === 'principal') g.signer.principal = 'other';
    if (change === 'tier') g.tier = 'administrative';
    if (change === 'delegation') g.delegationRef = 'other';
    if (change === 'key') g.signer.keyId = routine;
    if (change === 'createdAt') g.createdAt = '2026-09-24T10:01:00Z';
    fixtureProof(g, routine);
    expect(grantDelegationFailure(b.trustRoot, g, routine, strictAt, strictAt)).not.toBeNull();
  });
  it('binds the entire grant, including human evidence, to its compact digest', async () => {
    const { g, failure } = await fixture(); g.provenance.nativeEventRef = 'substituted';
    expect(failure()).toBe('approval-grant-digest');
  });
  it.each(['segment', 'predicate', 'grant', 'downgrade'])('refuses mismatched %s versions', async change => {
    const { b, s, g } = await fixture();
    if (change === 'predicate') s.predicateType = 'https://aiwg.io/attestations/effect/v1';
    if (change === 'grant') Object.assign(g, { apiVersion: 'authorization-grant.aiwg.io/v2' });
    if (change === 'downgrade') { Object.assign(g, { apiVersion: 'authorization-grant.aiwg.io/v2' }); delete (g as Partial<AuthorizationGrantV3>).approvalProof; }
    fixtureReplace(b, s);
    if (change === 'segment') b.inclusion.segments[0].lines[1].schemaVersion = 'aiwg.effect.segment-line.v1';
    expect(decodeSegmentLine(JSON.stringify(b.inclusion.segments[0].lines[1]))).toHaveProperty('failure');
  });
  it('prevents product generic record-v2 signing', async () => {
    const { s } = await fixture();
    await expect(signSegmentLine(s, new LedgerSigningKey(testKey('a')))).rejects.toMatchObject({ reason: 'approval-issuance-unavailable' });
  });
  it('requires a verifier-owned pin and strict policy and refuses format downgrade', async () => {
    const { b } = await fixture(); const pin = structuredClone(b.trustRoot);
    b.trustRoot.signed.version++; b.rootVersion++;
    expect(verifyAuthorizationBundle(b, pin, strictAt, policy).reason).toBe('TRUST_ROOT_MISMATCH');
    const f = await fixture(); f.b.schemaVersion = 'aiwg.authorization-bundle.v1';
    expect(verifyAuthorizationBundle(f.b, f.b.trustRoot, strictAt, policy).exitCode).not.toBe(0);
  });
  it.each(['writer', 'tail', 'checkpoint', 'stale', 'revoked', 'routine-revoked', 'workspace'])('rejects bundle %s evidence', async change => {
    const { b, g } = await fixture();
    if (change === 'writer') b.inclusion.segments.pop();
    if (change === 'tail') b.inclusion.segments[0].lines.pop();
    if (change === 'checkpoint') delete (b as Partial<typeof b>).checkpoint;
    if (change === 'stale') b.trustRoot.signed.policy.maxFreezeSeconds = 0;
    if (change === 'revoked') b.trustRoot.signed.revocations.push({ identityId: 'approval', keyId: g.keyId, effectiveAt: strictAt,
      compromisedFrom: g.createdAt, reason: 'Synthetic compromise', scope: b.trustRoot.signed.root.scope });
    if (change === 'routine-revoked') b.trustRoot.signed.revocations.push({ identityId: 'operator@example.test',
      keyId: b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid, effectiveAt: strictAt,
      compromisedFrom: g.createdAt, reason: 'Synthetic routine compromise', scope: b.trustRoot.signed.root.scope });
    if (change === 'stale' || change === 'revoked' || change === 'routine-revoked') (await import('../../fixtures/effects/authorization-trust.js')).signedRoot(b.trustRoot);
    expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, change === 'workspace' ? { ...policy, workspace: '/other' } : policy).exitCode).not.toBe(0);
  });
});

it('keeps the historical routine key binding after a routine rotation', async () => {
  const { b } = await fixture();
  const { rotateKeyring } = await import('../../../src/effects/keyring.js');
  const successor = new LedgerSigningKey(testKey('b'));
  b.keyring = await rotateKeyring(b.keyring, new LedgerSigningKey(testKey('a')), successor, '2026-09-24T10:00:01Z');
  b.trustRoot.signed.identities.push({ id: 'successor', independenceGroup: 'successor', kind: 'public-key', algorithm: 'ed25519', publicKey: successor.publicKey });
  (await import('../../fixtures/effects/authorization-trust.js')).signedRoot(b.trustRoot);
  (await import('../../fixtures/effects/strict-approval.js')).fixtureCheckpoint(b, 'b');
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy).status).toBe('verified');
  const s = fixtureStatement(b), g = s.predicate.authorizationGrant as AuthorizationGrantV3;
  fixtureProof(g, successor.keyid); fixtureReplace(b, s);
  (await import('../../fixtures/effects/strict-approval.js')).fixtureCheckpoint(b, 'b');
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy).exitCode).not.toBe(0);
});

it('checks delegation validity at both approval time and outer record time', async () => {
  const { b, g, routine } = await fixture();
  b.trustRoot.signed.delegations[0].expiresAt = '2026-09-24T10:00:01Z';
  expect(grantDelegationFailure(b.trustRoot, g, routine, strictAt, strictAt)).toContain('not-yet-valid');
});

it('portable v3 role authority compares delegation and expected assignment independently', async () => {
  for (const digest of ['a', 'b']) {
    const { b, s, g, routine } = await fixture();
    const resource = `role:sha256:${digest.repeat(64)}`, assignment = { agent: 'researcher', repo: 'example/repo', environment: 'local' };
    g.scope = { categories: ['role.change', 'role.assign'], targets: ['repo:example/repo', 'workspace:/synthetic/workspace', 'agent:researcher'],
      environments: ['local'], resources: [resource], verbs: ['compile', 'assign'] };
    g.actionDigest = payloadDigest(canonicalJson({ roleDigest: resource.slice(5), assignment, workspace: policy.workspace }));
    b.trustRoot.signed.delegations[0].authorizationScope = { tiers: ['standard'], repos: ['example/repo'], environments: ['local'],
      categories: ['role.change', 'role.assign'], resources: [resource, 'docs/*'] };
    (await import('../../fixtures/effects/authorization-trust.js')).signedRoot(b.trustRoot);
    fixtureProof(g, routine); fixtureReplace(b, s);
    const expected = { ...policy, roleResource: resource, assignment };
    expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, expected).status).toBe('verified');
    expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, { ...expected, roleResource: `role:sha256:${'f'.repeat(64)}` }).reason).toBe('ROLE_ASSIGNMENT_MISMATCH');
    const validAction = g.actionDigest; g.actionDigest = payloadDigest('wrong assignment');
    fixtureProof(g, routine); fixtureReplace(b, s);
    expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, expected).reason).toBe('ROLE_ASSIGNMENT_MISMATCH');
    g.actionDigest = validAction; fixtureProof(g, routine); fixtureReplace(b, s);
    b.trustRoot.signed.delegations[0].authorizationScope!.resources = [`role:sha256:${'f'.repeat(64)}`, 'docs/*'];
    (await import('../../fixtures/effects/authorization-trust.js')).signedRoot(b.trustRoot);
    expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, expected).reason).toBe('SIGNER_OUTSIDE_SCOPE');
  }
});

it('requires every writer in a checkpoint containing mixed complete prefixes', async () => {
  const { b } = await fixture();
  const old = JSON.parse(Buffer.from(b.inclusion.segments[0].lines[0].envelope.payload, 'base64').toString('utf8'));
  old.predicate.writer = 'writer-b';
  const { fixtureLine, fixtureCheckpoint } = await import('../../fixtures/effects/strict-approval.js');
  b.inclusion.segments.push({ writer: 'writer-b', lines: [fixtureLine(old, 'a', false)] }); fixtureCheckpoint(b);
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy).status).toBe('verified');
  b.inclusion.segments.pop();
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy).reason).toBe('CHECKPOINT_INCLUSION_MISMATCH');
});

it.each(['administrative', 'break-glass'] as const)('verifies the complete %s v3 read shape without granting execution', async tier => {
  const { b, s, g, routine } = await fixture();
  g.tier = tier; g.actionDigest = `sha256:${'a'.repeat(64)}`;
  if (tier === 'break-glass') { g.reason = 'Synthetic emergency'; g.reviewRequiredBy = g.expiresAt; }
  b.trustRoot.signed.root.authorizationScope!.tiers = [tier];
  b.trustRoot.signed.delegations[0].authorizationScope!.tiers = [tier];
  fixtureProof(g, routine); fixtureReplace(b, s);
  (await import('../../fixtures/effects/authorization-trust.js')).signedRoot(b.trustRoot);
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy)).toMatchObject({ status: 'verified', tier });
});

it('requires the grant to remain unexpired at the outer record time', async () => {
  const { b, g, routine } = await fixture();
  g.expiresAt = strictAt; fixtureProof(g, routine);
  expect(approvalProofFailure(b.trustRoot, g, routine, strictAt)).toBe('approval-grant-expired');
  g.expiresAt = '2026-09-24T10:00:03Z'; fixtureProof(g, routine);
  expect(approvalProofFailure(b.trustRoot, g, routine, strictAt)).toBeNull();
});


it('requires strict approval proof for an otherwise valid legacy bundle pinned to its own root', async () => {
  const b = await bundleFixture(), pin = structuredClone(b.trustRoot);
  expect(verifyAuthorizationBundle(b, pin, strictAt)).toMatchObject({ status: 'verified', reason: 'VERIFIED' });
  expect(verifyAuthorizationBundle(b, pin, strictAt, policy)).toMatchObject({
    status: 'policy-denied', reason: 'STRICT_APPROVAL_PROOF_REQUIRED',
  });
});

it('refuses a bundle labelled v2 selecting a v2 grant with BUNDLE_VERSION_MISMATCH', async () => {
  const b = await bundleFixture();
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt).status).toBe('verified');
  b.schemaVersion = 'aiwg.authorization-bundle.v2';
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy)).toMatchObject({
    status: 'policy-denied', reason: 'BUNDLE_VERSION_MISMATCH',
  });
});

it('requires independent approval in both shared live trust and portable verification', async () => {
  const { b, s, g, routine } = await fixture();
  expect(grantDelegationFailure(b.trustRoot, g, routine, strictAt, strictAt)).toBeNull();
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy).status).toBe('verified');
  // Keep the proof, principal, delegation and signatures valid with the routine key.
  g.keyId = g.signer.keyId = routine; g.signer.principal = 'operator@example.test';
  b.trustRoot.signed.delegations[0].keyIds = [g.signer.principal]; signedRoot(b.trustRoot);
  fixtureProof(g, routine, {}, canonicalJson, 'a'); fixtureReplace(b, s);
  expect(approvalProofFailure(b.trustRoot, g, routine, strictAt)).toBeNull();
  expect(grantDelegationFailure(b.trustRoot, g, routine, strictAt, strictAt)).toBe('independent-approval-required');
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy)).toMatchObject({
    status: 'policy-denied', reason: 'INDEPENDENT_APPROVAL_REQUIRED',
  });
});

it('checks the delegation window at proof time even when it covers record time', async () => {
  const { b, s, g, routine } = await fixture();
  s.predicate.recordedAt = strictAt; b.checkpoint.createdAt = strictAt; fixtureReplace(b, s);
  expect(grantDelegationFailure(b.trustRoot, g, routine, s.predicate.recordedAt, strictAt)).toBeNull();
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy).status).toBe('verified');
  // Proof signedAt is 10:00:00, record time is 10:00:02.
  b.trustRoot.signed.delegations[0].notBefore = '2026-09-24T10:00:01Z'; signedRoot(b.trustRoot);
  expect(approvalProofFailure(b.trustRoot, g, routine, s.predicate.recordedAt)).toBeNull();
  expect(grantDelegationFailure(b.trustRoot, g, routine, s.predicate.recordedAt, strictAt))
    .toBe(`delegation '${g.delegationRef}': expired-or-not-yet-valid`);
  expect(verifyAuthorizationBundle(b, b.trustRoot, strictAt, policy).reason).toBe('SIGNER_OUTSIDE_SCOPE');
});
