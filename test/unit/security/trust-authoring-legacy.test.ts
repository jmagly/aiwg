// Hand-authored legacy roots retain public verification, policy and forward-update compatibility.
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bootstrapTrustRoot, canonicalJson, parseTrustRoot, sha256, trustRootSigningBytes, verifyRootTransition } from '../../../src/security/artifact-trust.js';
import { parsePublicTrustRoot, signatureProgress } from '../../../src/security/trust-authoring.js';
import { authoringFixture, treeBytes, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { legacyTrust, p256Der, p256Order, p256Scalars, type LegacyKind } from '../../fixtures/effects/authorization-trust-legacy.js';

let h: AuthoringFixture;
beforeEach(() => { h = authoringFixture(); });
afterEach(() => h.cleanup());
const now = '2026-12-16T12:00:00Z';
const kinds: LegacyKind[] = ['ed25519', 'p256', 'compressed-ec', 'rsa', 'sigstore'];

describe('P13 deterministic legacy public trust fixtures', () => {
  it.each(kinds)('%s parses, verifies and accepts an externally signed N+1 without identity rewriting', async kind => {
    const fixture = legacyTrust(kind), original = Buffer.from(fixture.bytes);
    expect(legacyTrust(kind).bytes).toEqual(original);
    const parsed = parseTrustRoot(original), publicParsed = parsePublicTrustRoot(original);
    expect(publicParsed).toEqual(parsed);
    const initial = bootstrapTrustRoot(original, sha256(original), now);
    expect(initial.authorizedIdentities).toEqual(['root']);
    const identities = structuredClone(parsed.signed.identities), policy = structuredClone(parsed.signed.policy);
    const next = structuredClone(parsed); next.signed.version++; next.signed.issuedAt = now;
    const candidate = fixture.signBody(next);
    const state = structuredClone(initial.state);
    const transitioned = verifyRootTransition(original, candidate, state, now);
    expect(transitioned.state.rootVersion).toBe(2);
    expect(transitioned.state.rootSha256).toBe(sha256(candidate));
    expect(state).toEqual(initial.state);
    expect(next.signed.identities).toEqual(identities); expect(next.signed.policy).toEqual(policy);
    expect(next.signed.sigstoreProfiles).toEqual(parsed.signed.sigstoreProfiles);
    writeFileSync(h.file('legacy.json'), original); writeFileSync(h.file('next.json'), candidate);
    writeFileSync(h.file('state.json'), canonicalJson(initial.state)); mkdirSync(h.file('archive'), { mode: 0o700 });
    const protectedBefore = treeBytes(h.workspace), registryBefore = readFileSync(h.registryFile);
    const response = await h.text(['trust', 'update', '--current', h.file('legacy.json'), '--next', h.file('next.json'),
      '--state', h.file('state.json'), '--archive-dir', h.file('archive')]);
    expect(response.exitCode, response.message).toBe(0);
    expect(JSON.parse(readFileSync(h.file('state.json'), 'utf8')).rootVersion).toBe(2);
    expect(readFileSync(h.file('legacy.json'))).toEqual(original);
    expect(treeBytes(h.workspace)).toEqual(protectedBefore); expect(readFileSync(h.registryFile)).toEqual(registryBefore);
  });

  it.each(kinds)('%s inspection reports complete policy and opaque legacy authority without a local grant', async kind => {
    const fixture = legacyTrust(kind); writeFileSync(h.file('legacy.json'), fixture.bytes);
    const before = treeBytes(h.home);
    const { result, response } = await h.run(['trust', 'inspect', '--file', h.file('legacy.json'), '--show-scopes']);
    expect(response.exitCode, response.message).toBe(0);
    expect(result).toMatchObject({ localAuthority: false, independentCheck: false, rootVersion: 1 });
    const report = result.authoring!;
    expect(report.finalFingerprint).toBe(`sha256:${sha256(fixture.bytes)}`);
    expect(report.report.sections.map(section => section.kind)).toEqual(['root-members', 'identities', 'ceilings', 'delegations', 'policy', 'exemptions', 'marketplace', 'sigstore', 'revocations', 'changes']);
    const facts = JSON.stringify(report.report.sections);
    for (const value of ['legacy policy', 'required', '3600', 'legacy/docs', 'cross-asset-required', 'historical scoped compromise',
      '2027-01-01T00:00:00Z', '2026-12-31T00:00:00Z', '2027-01-02T00:00:00Z']) expect(facts).toContain(value);
    if (kind === 'sigstore') {
      expect(facts).toContain('legacy-public'); expect(facts).toContain('release-ci');
      const section = report.report.sections.find(section => section.kind === 'sigstore')!;
      expect(section.facts[0].digest).toBe(`sha256:${sha256(Buffer.from(canonicalJson(fixture.root.signed.sigstoreProfiles[0].trustedRoot)))}`);
    }
    expect(report.rawScopes).toHaveLength(fixture.root.signed.delegations.length + 1);
    expect(treeBytes(h.home)).toEqual(before);
  });

  it('P02 verifies both P-256 S representatives without adding another authority', () => {
    const fixture = legacyTrust('p256'), signature = Buffer.from(fixture.root.signatures[0].sig, 'base64');
    const [r, s] = p256Scalars(signature), other = p256Der(r, p256Order - s);
    for (const sig of [signature, other]) {
      const root = structuredClone(fixture.root); root.signatures[0].sig = sig.toString('base64');
      const bytes = Buffer.from(canonicalJson(root));
      expect(bootstrapTrustRoot(bytes, sha256(bytes), now).authorizedIdentities).toEqual(['root']);
      expect(signatureProgress(root).newQuorum).toMatchObject({ normalizedGroups: ['root'], satisfied: true });
    }
  });

  it('P02 duplicate malleated P-256 signatures refuse attachment without changing files', async () => {
    const fixture = legacyTrust('p256'), root = fixture.root;
    const [r, s] = p256Scalars(Buffer.from(root.signatures[0].sig, 'base64'));
    const draft = { mediaType: 'application/vnd.aiwg.artifact-trust-draft.v1+json', schemaVersion: 'aiwg.artifact-trust-draft.v1',
      signed: root.signed, base: null, roleInputs: [], hostKeyId: null, signatures: root.signatures };
    writeFileSync(h.file('draft.json'), canonicalJson(draft)); writeFileSync(h.file('sig'), p256Der(r, p256Order - s));
    const before = treeBytes(h.home);
    const { response, result } = await h.run(['trust', 'attach-signature', '--draft', h.file('draft.json'), '--out', h.file('duplicate.json'),
      '--identity-id', 'root', '--signature-file', h.file('sig'), '--signature-encoding', 'p256-der', '--payload-sha256', sha256(trustRootSigningBytes(root))]);
    expect(response.exitCode).toBe(2); expect(result.reason).toBe('INVALID_AUTHORING_INPUT');
    expect(result.independentCheck).toBe(false); expect(treeBytes(h.home)).toEqual(before);
  });

  it.each(['ed25519', 'compressed-ec', 'rsa'] as const)('P11 rejects ignored trailing DER in legacy %s material', async kind => {
    const fixture = legacyTrust(kind), identity = fixture.root.signed.identities[0];
    if (identity.kind !== 'public-key') throw new Error('fixture identity');
    identity.publicKey = Buffer.concat([Buffer.from(identity.publicKey, 'base64'), Buffer.from('ignored trailing bytes')]).toString('base64');
    writeFileSync(h.file('legacy.json'), fixture.signBody(fixture.root)); const before = treeBytes(h.home);
    const { result, response } = await h.run(['trust', 'inspect', '--file', h.file('legacy.json')]);
    expect(response.exitCode).toBe(2); expect(result.reason).toBe('INVALID_AUTHORING_INPUT');
    expect(result.independentCheck).toBe(false); expect(treeBytes(h.home)).toEqual(before);
  });
  it('P11 rejects ignored trailing DER hidden inside a public PEM block', async () => {
    const fixture = legacyTrust('ed25519'), identity = fixture.root.signed.identities[0];
    if (identity.kind !== 'public-key') throw new Error('fixture identity');
    const encoded = Buffer.concat([Buffer.from(identity.publicKey, 'base64'), Buffer.from('ignored')]).toString('base64');
    identity.publicKey = `-----BEGIN PUBLIC KEY-----\n${encoded}\n-----END PUBLIC KEY-----\n`;
    writeFileSync(h.file('legacy.json'), fixture.signBody(fixture.root)); const before = treeBytes(h.home);
    const { response, result } = await h.run(['trust', 'inspect', '--file', h.file('legacy.json')]);
    expect(response.exitCode).toBe(2); expect(result.reason).toBe('INVALID_AUTHORING_INPUT');
    expect(result.independentCheck).toBe(false); expect(treeBytes(h.home)).toEqual(before);
  });

  it('P13 RSA-only previous quorum is refused at draft-next preflight before an unfinishable ceremony', async () => {
    const fixture = legacyTrust('rsa'); writeFileSync(h.file('root.json'), fixture.bytes);
    writeFileSync(h.file('state.json'), canonicalJson(bootstrapTrustRoot(fixture.bytes, sha256(fixture.bytes)).state));
    const before = treeBytes(h.home);
    const { result, response } = await h.run(['trust', 'draft', 'next', '--current', h.file('root.json'), '--state', h.file('state.json'),
      '--change', 'remove-delegation', '--delegation-ref', 'operator-standard', '--expires-at', '2028-01-01T00:00:00Z', '--out', h.file('impossible.json')]);
    expect(treeBytes(h.home)).toEqual(before);
    expect(response.exitCode).toBe(2); expect(result.reason).toBe('INVALID_AUTHORING_INPUT');
  });

  it('P03 inspection identifies ignored surplus invalid historical signatures', async () => {
    const fixture = legacyTrust('ed25519'); fixture.root.signatures.push({ identityId: 'root', sig: Buffer.alloc(64).toString('base64') });
    writeFileSync(h.file('legacy.json'), canonicalJson(fixture.root)); const before = treeBytes(h.home);
    const response = await h.text(['trust', 'inspect', '--file', h.file('legacy.json')]);
    expect(response.exitCode).toBe(0); expect(treeBytes(h.home)).toEqual(before);
    expect(response.message).toMatch(/ignor(?:ed|ing).*invalid.*signature/i);
    const json = await h.run(['trust', 'inspect', '--file', h.file('legacy.json')]);
    expect(json.result.authoring!.ignoredInvalidSignatures).toEqual([1]);
    expect(json.result.authoring!.progress!.newQuorum!.satisfied).toBe(true);
  });
});

it('public verify trust bootstrap --state accepts a 0775 staging directory', async () => {
  const fixture = legacyTrust('ed25519'); writeFileSync(h.file('legacy.json'), fixture.bytes);
  chmodSync(h.staging, 0o775);
  const response = await h.text(['trust', 'bootstrap', '--root', h.file('legacy.json'), '--fingerprint', sha256(fixture.bytes), '--state', h.file('public-state.json')]);
  expect(response.exitCode, response.message).toBe(0);
  expect(JSON.parse(readFileSync(h.file('public-state.json'), 'utf8')).rootSha256).toBe(sha256(fixture.bytes));
});
