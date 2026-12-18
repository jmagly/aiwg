// Exercises the signed ledger, pinned root lifecycle, delegation checks and compromise cutoffs offline.
import { readFile, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { recordAuthorizationGrant, readAuthorizationGrants, verifyAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { authorizationGrantIdentity, type AuthorizationGrantV2 } from '../../../src/effects/authorization-grant.js';
import { canonicalJson, validateTrustRoot } from '../../../src/security/artifact-trust.js';
import { grantDelegationFailure, grantKeyRevocationFailure } from '../../../src/effects/authorization-trust.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { recordIntent, rotateKey } from '../../../src/effects/ledger.js';
import { decodeSegmentLine, signSegmentLine, statementFor } from '../../../src/effects/records.js';
import { segmentFile } from '../../../src/effects/store.js';
import { effectKeyRevokedAt, type EffectKeyRevocation } from '../../../src/effects/key-revocation.js';
import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';
import { authorizationRoot, installAuthorizationRoot, signedRoot } from '../../fixtures/effects/authorization-trust.js';
import { harness, testKey } from './helpers.js';

function grant(id = 'bound', tier: AuthorizationGrantV2['tier'] = 'standard', label = 'a'): AuthorizationGrantV2 {
  const keyId = new LedgerSigningKey(testKey(label)).keyid;
  return { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', grantId: id, tier,
    keyId, delegationRef: 'operator-standard', signer: { keyId, principal: 'operator@example.test' },
    ...(tier !== 'standard' ? { actionDigest: `sha256:${'a'.repeat(64)}` } : {}),
    ...(tier === 'break-glass' ? { reason: 'synthetic emergency', reviewRequiredBy: '2026-09-25T12:00:00Z' } : {}),
  };
}

describe('grant signer authority', () => {
  it('refuses administrative grants before signing and names the standard delegation', async () => {
    const h = harness();
    try {
      const ledger = h.ledger(); await installAuthorizationRoot(h.dir, authorizationRoot(), ledger.now());
      await recordAuthorizationGrant(ledger, grant());
      const before = await readFile(segmentFile(ledger.paths(), ledger.writer));
      await expect(recordAuthorizationGrant(ledger, grant('admin', 'administrative'))).rejects.toThrow("delegation 'operator-standard'");
      // A generic writer also goes through the signing boundary.
      const g = grant('bypass', 'administrative');
      await expect(recordIntent(ledger, { ...authorizationGrantIdentity(g.grantId), authorizationGrant: g,
        payloadDigest: payloadDigest(canonicalJson(g)) })).rejects.toThrow('scope-does-not-cover-administrative');
      expect(await readFile(segmentFile(ledger.paths(), ledger.writer))).toEqual(before);
    } finally { h.cleanup(); }
  });

  it.each(['tiers', 'categories', 'repos', 'environments', 'resources'] as const)('rejects child %s wider than its delegator', field => {
    const root = authorizationRoot();
    if (field !== 'tiers') root.signed.delegations[0].authorizationScope![field] = ['narrow/*'];
    const child = structuredClone(root.signed.delegations[0]); child.id = 'child'; child.parent = 'operator-standard';
    if (field === 'tiers') child.authorizationScope!.tiers = ['administrative'];
    else child.authorizationScope![field] = ['*'];
    root.signed.delegations.push(child);
    expect(() => validateTrustRoot(root)).toThrow("delegation 'child' expands parent authorization scope");
  });

  it('uses namespace prefix containment for nested scopes and refuses implicit root authorization', () => {
    const root = authorizationRoot();
    root.signed.root.authorizationScope!.repos = ['example/*'];
    root.signed.delegations[0].authorizationScope!.repos = ['example/repo'];
    root.signatures = [{ sig: 'placeholder' }];
    expect(() => validateTrustRoot(root)).not.toThrow();
    delete root.signed.root.authorizationScope;
    expect(() => validateTrustRoot(root)).toThrow('expands parent authorization scope');
  });

  it('checks expiry and notBefore at signing time, retaining valid historical grants after delegation expiry', async () => {
    const h = harness();
    try {
      const ledger = h.ledger(); const root = authorizationRoot();
      root.signed.delegations[0].expiresAt = '2026-09-24T10:00:01Z';
      await installAuthorizationRoot(h.dir, root, ledger.now());
      await recordAuthorizationGrant(ledger, grant()); h.clock.advance(1000);
      await expect(recordAuthorizationGrant(ledger, grant('expired'))).rejects.toThrow('expired-or-not-yet-valid');
      expect((await readAuthorizationGrants(ledger)).grants.map(entry => entry.grant.grantId)).toEqual(['bound']);
      root.signed.delegations[0].expiresAt = '2027-01-01T00:00:00Z';
      root.signed.delegations[0].notBefore = '2026-09-24T11:00:00Z';
      expect(grantDelegationFailure(root, grant(), grant().keyId, ledger.now(), ledger.now())).toContain('not-yet-valid');
    } finally { h.cleanup(); }
  });

  it.each(['key', 'principal', 'reference', 'scope', 'threshold', 'createdAt'] as const)('refuses incorrect %s binding', async field => {
    const h = harness();
    try {
      const ledger = h.ledger(); const root = authorizationRoot(); const g = grant();
      if (field === 'key') g.signer.keyId = `sha256:${'f'.repeat(64)}`;
      if (field === 'principal') g.signer.principal = 'unknown';
      if (field === 'reference') g.signer.delegationRef = 'unrelated';
      if (field === 'scope') root.signed.delegations[0].authorizationScope!.resources = ['other/*'];
      if (field === 'threshold') {
        root.signed.delegations[0].keyIds.push('root'); root.signed.delegations[0].threshold = 2;
      }
      if (field === 'createdAt') g.createdAt = '2026-09-24T11:00:00Z';
      await installAuthorizationRoot(h.dir, root, ledger.now());
      await expect(recordAuthorizationGrant(ledger, g)).rejects.toThrow("delegation 'operator-standard'");
    } finally { h.cleanup(); }
  });

  it('rejects an otherwise valid ledger signature whose embedded principal was substituted', async () => {
    const h = harness();
    try {
      const ledger = h.ledger(); await installAuthorizationRoot(h.dir, authorizationRoot(), ledger.now());
      await recordAuthorizationGrant(ledger, grant());
      const file = segmentFile(ledger.paths(), ledger.writer);
      const decoded = decodeSegmentLine((await readFile(file, 'utf8')).trim());
      if ('failure' in decoded) throw new Error(decoded.failure);
      const p = decoded.statement.predicate;
      (p.authorizationGrant as AuthorizationGrantV2).signer.principal = 'unknown';
      p.payloadDigest = payloadDigest(canonicalJson(p.authorizationGrant));
      const line = (await signSegmentLine(statementFor(p), await ledger.signingKey()));
      await writeFile(file, JSON.stringify(line) + '\n');
      expect((await readAuthorizationGrants(ledger)).grants).toEqual([]);
    } finally { h.cleanup(); }
  });

  it('fails closed on missing or substituted pinned trust and preserves v1 without a root', async () => {
    const h = harness();
    try {
      const ledger = h.ledger(); await recordAuthorizationGrant(ledger, grantFixture());
      await expect(recordAuthorizationGrant(ledger, grant())).rejects.toThrow('authorization trust unavailable');
      const installed = await installAuthorizationRoot(h.dir, authorizationRoot(), ledger.now());
      await recordAuthorizationGrant(ledger, grant());
      const state = installed.state(); state.rootSha256 = '0'.repeat(64);
      await writeFile(installed.stateFile, JSON.stringify(state));
      expect((await readAuthorizationGrants(ledger)).failures).toEqual([{ reason: 'authorization-trust-unavailable' }]);
    } finally { h.cleanup(); }
  });
});

describe('effect key revocation in signed trust roots', () => {
  it.each(['v1', 'v2'])('retains earlier %s grants while rejecting the compromise interval across key rotation', async version => {
    const create = (id: string, label = 'a') => version === 'v2' ? grant(id, 'standard', label) : { ...grantFixture(), grantId: id };
    const h = harness();
    try {
      const ledger = h.ledger(); const root = authorizationRoot();
      const nextKey = new LedgerSigningKey(testKey('b'));
      root.signed.identities.push({ id: 'successor', independenceGroup: 'successor', kind: 'public-key', algorithm: 'ed25519', publicKey: nextKey.publicKey });
      root.signed.delegations[0].keyIds.push('successor');
      const installed = await installAuthorizationRoot(h.dir, root, ledger.now());
      await recordAuthorizationGrant(ledger, create('earlier'));
      h.clock.advance(1000); await recordAuthorizationGrant(ledger, create('compromised'));
      h.clock.advance(1000); await rotateKey(ledger, staticKeyProvider(testKey('b')));
      const successor = create('successor', 'b');
      if (successor.apiVersion === 'authorization-grant.aiwg.io/v2') successor.signer.principal = 'successor';
      await recordAuthorizationGrant(ledger, successor);
      h.clock.advance(1000);
      const next = structuredClone(root); next.signed.version++;
      next.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', keyId: grant().keyId,
        identityId: 'operator@example.test', effectiveAt: ledger.now(), compromisedFrom: '2026-09-24T10:00:01Z',
        compromisedUntil: '2026-09-24T10:00:02Z', reason: 'Synthetic compromise', scope: root.signed.root.scope });
      await installed.transition(next, ledger.now());
      const read = await readAuthorizationGrants(ledger);
      expect(read.failures).toEqual([]);
      expect(read.grants.map(entry => entry.grant.grantId).sort()).toEqual(['earlier', 'successor']);
      expect(read.rejected?.[0].reason).toContain('key-revoked');
      expect((await verifyAuthorizationGrants(ledger)).ok).toBe(false);
      expect((await verifyAuthorizationGrants(ledger)).ok).toBe(false);
    } finally { h.cleanup(); }
  });

  it('honors effective time, inclusive compromise boundaries and earlier signatures', () => {
    const r: EffectKeyRevocation = { schemaVersion: 'aiwg.effect.key-revocation.v1', keyId: grant().keyId,
      identityId: 'operator', effectiveAt: '2026-09-25T10:00:00Z', compromisedFrom: '2026-09-24T10:00:00Z',
      compromisedUntil: '2026-09-24T11:00:00Z', reason: 'synthetic', scope: authorizationRoot().signed.root.scope };
    expect(effectKeyRevokedAt(r, r.compromisedFrom!, '2026-09-25T09:00:00Z')).toBe(false);
    for (const at of [r.compromisedFrom!, r.compromisedUntil!, r.effectiveAt]) expect(effectKeyRevokedAt(r, at, r.effectiveAt)).toBe(true);
    for (const at of ['2026-09-24T09:59:59Z', '2026-09-24T11:00:01Z']) expect(effectKeyRevokedAt(r, at, r.effectiveAt)).toBe(false);
  });

  it('rejects unordered intervals and mismatched public key revocations', async () => {
    const h = harness();
    try {
      const root = authorizationRoot();
      root.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', keyId: grant().keyId,
        identityId: 'operator@example.test', effectiveAt: h.ledger().now(), compromisedFrom: '2026-09-24T11:00:00Z',
        compromisedUntil: '2026-09-24T10:00:00Z', reason: 'synthetic', scope: root.signed.root.scope });
      expect(() => validateTrustRoot(root)).toThrow('interval must be ordered');
      root.signed.revocations[0].compromisedUntil = '2026-09-24T12:00:00Z';
      root.signed.revocations[0].keyId = `sha256:${'e'.repeat(64)}`;
      expect(() => validateTrustRoot(root)).toThrow('keyId does not match identity');
    } finally { h.cleanup(); }
  });
});


it('exports normalized groups and refuses invalid installed labels with their remedy', async () => {
  const h = harness();
  try {
    const root = authorizationRoot(); root.signed.identities[1].independenceGroup = 'Joe';
    const ledger = h.ledger(); const installed = await installAuthorizationRoot(h.dir, root, ledger.now());
    await recordAuthorizationGrant(ledger, grant());
    expect((await readAuthorizationGrants(ledger)).principalGroups?.['operator@example.test']).toBe('joe');
    root.signed.identities[0].independenceGroup = 'joe ';
    await writeFile(installed.rootFile, signedRoot(root));
    const failure = (await readAuthorizationGrants(ledger)).failures[0].reason;
    expect(failure).toContain('"Joe"'); expect(failure).toContain('"joe "');
    expect(failure).toContain('aiwg effect keys adopt --trust archive-invalid');
    await expect(recordAuthorizationGrant(ledger, grant('invalid'))).rejects.toThrow('aiwg effect keys adopt --trust archive-invalid');
  } finally { h.cleanup(); }
});
it.each(['v1', 'v2'] as const)('applies global revocation to %s grants without inventing a repo', version => {
  const root = authorizationRoot();
  const g = version === 'v1' ? grantFixture() : grant();
  g.scope.targets = ['workspace:/synthetic'];
  root.signed.revocations.push({ identityId: 'operator@example.test', effectiveAt: '2026-09-24T10:00:00Z',
    reason: 'synthetic', scope: { assetTypes: ['authorization-grant'], namespaces: ['*'], channels: ['standard'] } });
  const keyId = grant().keyId; const at = '2026-09-24T11:00:00Z';
  expect(grantKeyRevocationFailure(root, g, keyId, at, at)).toBe('key-revoked');
  root.signed.revocations[0].scope.namespaces = ['example/repo'];
  expect(grantKeyRevocationFailure(root, g, keyId, at, at)).toBeNull();
  g.scope.targets.push('repo:other/repo', 'repo:example/repo');
  expect(grantKeyRevocationFailure(root, g, keyId, at, at)).toBe('key-revoked');
  root.signed.revocations[0].scope.channels = ['administrative'];
  expect(grantKeyRevocationFailure(root, g, keyId, at, at)).toBeNull();
});

it.each(['standard', 'administrative', 'break-glass'] as const)('matches no-repo global revocations for %s regardless of grant environment', tier => {
  const root = authorizationRoot([tier]); const g = grant('global', tier);
  g.scope.targets = ['workspace:/synthetic']; g.scope.environments = ['local', 'testnet'];
  root.signed.revocations.push({ identityId: 'operator@example.test', effectiveAt: '2026-09-24T10:00:00Z',
    reason: 'synthetic', scope: { assetTypes: ['authorization-grant'], namespaces: ['*'], channels: ['*'] } });
  expect(grantKeyRevocationFailure(root, g, g.keyId, '2026-09-24T11:00:00Z', '2026-09-24T09:00:00Z')).toBeNull();
  expect(grantKeyRevocationFailure(root, g, g.keyId, '2026-09-24T11:00:00Z', '2026-09-24T10:00:00Z')).toBe('key-revoked');
});
