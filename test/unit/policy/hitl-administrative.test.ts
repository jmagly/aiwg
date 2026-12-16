// Resolver edge cases use host snapshots; signature/delegation verification lives in effects tests.
import { describe, expect, it } from 'vitest';
import { resolveHitlAuthorization } from '../../../src/policy/hitl.js';
import type { HitlAction, HitlContext } from '../../../src/policy/hitl-types.js';
import type { AuthorizationGrantV2 } from '../../../src/effects/authorization-grant.js';
import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';
import { context } from '../../fixtures/policy/hitl.js';

function fixture() {
  const c: HitlContext = context();
  c.layers[0].policy!.tiers = { administrative: { categories: ['admin.config.apply'], maxLifetimeSeconds: 3600, threshold: 1 } };
  const a: HitlAction = { category: 'admin.config.apply', repo: 'example/testnet', target: 'repo:example/testnet',
    environment: 'local', verb: 'apply', resources: ['.aiwg/aiwg.config', 'models.json'], reversible: true,
    impact: 'medium', inputDigest: `sha256:${'a'.repeat(64)}` };
  const g: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'administrative',
    grantId: 'admin-1', scope: { categories: [a.category], targets: [a.target!, 'workspace:/test'], environments: ['local'],
      verbs: ['apply'], resources: [...a.resources] }, constraints: { ...grantFixture().constraints, maxImpact: 'medium', conditions: [], maxUses: 1 },
    createdAt: '2026-10-27T00:45:00Z', expiresAt: '2026-10-27T01:30:00Z', actionDigest: a.inputDigest!,
    keyId: `sha256:${'b'.repeat(64)}`, delegationRef: 'admin', signer: { keyId: `sha256:${'b'.repeat(64)}`, principal: 'alice' } };
  c.durableAuthorization = { grants: [{ grant: g, effectId: 'effect-1', recordHash: `sha256:${'c'.repeat(64)}` }],
    failures: [], workspaces: ['/test'], uses: {}, digestUses: {} };
  return { c, a, g };
}
describe('administrative authorization resolver', () => {
  it('requires an administrative grant even if a session or profile grants the action', () => {
    const { c, a } = fixture(); c.durableAuthorization!.grants = [];
    expect(resolveHitlAuthorization(a, c)).toMatchObject({ decision: 'escalate', reason: 'administrative-grant-missing' });
  });
  it.each([
    ['missing digest', 'digest-missing', (f: ReturnType<typeof fixture>) => { delete f.a.inputDigest; }],
    ['wrong digest', 'digest-mismatch', (f: ReturnType<typeof fixture>) => { f.g.actionDigest = `sha256:${'d'.repeat(64)}`; }],
    ['expired', 'grant-expired', (f: ReturnType<typeof fixture>) => { f.c.now = f.g.expiresAt; }],
    ['no expiry', 'lifetime-exceeded', (f: ReturnType<typeof fixture>) => { f.g.expiresAt = 'until-revoked'; }],
    ['long lifetime', 'lifetime-exceeded', (f: ReturnType<typeof fixture>) => { f.g.createdAt = '2026-10-26T23:00:00Z'; }],
    ['missing ceiling', 'ceiling-missing', (f: ReturnType<typeof fixture>) => { delete f.c.layers[0].policy!.tiers; }],
    ['wrong category', 'category-outside-policy', (f: ReturnType<typeof fixture>) => { f.a.category = 'admin.role.write'; }],
    ['broad scope', 'descriptor-mismatch', (f: ReturnType<typeof fixture>) => { f.g.scope.categories.push('admin.role.write'); }],
    ['wildcard resources', 'descriptor-mismatch', (f: ReturnType<typeof fixture>) => { f.g.scope.resources = ['**']; }],
    ['wrong workspace', 'workspace', (f: ReturnType<typeof fixture>) => { f.c.durableAuthorization!.workspaces.push('/other'); }],
    ['already used', 'already-used', (f: ReturnType<typeof fixture>) => { f.c.durableAuthorization!.digestUses![f.a.inputDigest!] = 1; }],
    ['purged usage', 'already-used', (f: ReturnType<typeof fixture>) => { f.c.durableAuthorization!.usageUnavailable = true; }],
    ['revoked grant', 'revocation', (f: ReturnType<typeof fixture>) => { f.g.revokes = 'older'; }],
    ['future grant', 'createdAt', (f: ReturnType<typeof fixture>) => { f.g.createdAt = '2026-10-27T01:01:00Z'; }],
    ['conditions', 'conditions', (f: ReturnType<typeof fixture>) => { f.g.constraints.conditions.push('claim'); }],
  ] as const)('refuses %s with a named reason', (_name, reason, mutate) => {
    const f = fixture(); mutate(f);
    expect(resolveHitlAuthorization(f.a, f.c)).toMatchObject({ decision: 'escalate', reason: expect.stringContaining(reason) });
  });
  it('counts independent keys and principals and links every threshold approval', () => {
    const { c, a, g } = fixture(); c.layers[0].policy!.tiers!.administrative!.threshold = 2;
    const entry = c.durableAuthorization!.grants[0];
    const second = structuredClone(g); second.grantId = 'admin-2';
    c.durableAuthorization!.grants.push({ ...entry, grant: second, effectId: 'effect-2' });
    expect(resolveHitlAuthorization(a, c).reason).toContain('threshold-not-met:1/2');
    second.keyId = second.signer.keyId = `sha256:${'e'.repeat(64)}`;
    expect(resolveHitlAuthorization(a, c).reason).toContain('threshold-not-met:1/2');
    second.signer.principal = 'bob';
    c.durableAuthorization!.principalGroups = { alice: 'same-human', bob: 'same-human' };
    expect(resolveHitlAuthorization(a, c).reason).toContain('threshold-not-met:1/2');
    c.durableAuthorization!.principalGroups = { alice: 'Joe', bob: 'joe ' };
    expect(resolveHitlAuthorization(a, c).reason).toContain('threshold-not-met:1/2');
    c.durableAuthorization!.principalGroups.bob = 'other-human';
    expect(resolveHitlAuthorization(a, c)).toMatchObject({ decision: 'auto-authorized', tier: 'administrative',
      authorizationGrants: [{ grantId: 'admin-1' }, { grantId: 'admin-2' }] });
  });
  it('requires all policy layers and uses the tightest lifetime/use/threshold ceiling', () => {
    const { c, a } = fixture();
    c.layers[0].policy!.tiers!.administrative!.maxUses = 2;
    c.durableAuthorization!.grants[0].grant.constraints.maxUses = 2;
    c.durableAuthorization!.digestUses![a.inputDigest!] = 1;
    expect(resolveHitlAuthorization(a, c).decision).toBe('auto-authorized');
    c.layers.push({ source: 'member', policy: structuredClone(c.layers[0].policy) });
    c.layers[1].policy!.tiers!.administrative!.maxUses = 1;
    expect(resolveHitlAuthorization(a, c).reason).toContain('already-used');
  });
  it('does not enable standard or break-glass grants for admin descriptors', () => {
    const { c, a, g } = fixture();
    for (const tier of ['standard', 'break-glass'] as const) {
      g.tier = tier;
      expect(resolveHitlAuthorization(a, c).decision).toBe('escalate');
    }
  });
  it('retains platform constraints, explicit denial and secret/destructive exclusions', () => {
    const { c, a } = fixture(); c.platform = 'deny';
    expect(resolveHitlAuthorization(a, c).decision).toBe('deny'); delete c.platform;
    c.layers[0].policy!.deny.push({ categories: [a.category] });
    expect(resolveHitlAuthorization(a, c).reason).toBe('explicit-deny'); c.layers[0].policy!.deny = [];
    a.verb = 'delete'; expect(resolveHitlAuthorization(a, c).decision).toBe('escalate');
  });
  it('honors a separate signed revocation or supersession record', () => {
    const { c, a, g } = fixture();
    const revoked = { ...structuredClone(g), grantId: 'revocation', revokes: g.grantId };
    c.durableAuthorization!.grants.push({ grant: revoked, effectId: 'effect-revoke', recordHash: `sha256:${'f'.repeat(64)}` });
    expect(resolveHitlAuthorization(a, c).decision).toBe('escalate');
  });
  it('reports rejected delegation evidence and never authorizes a rejected grant', () => {
    const { c, a } = fixture(); c.durableAuthorization!.grants = [];
    c.durableAuthorization!.rejected = [{ reason: 'delegation admin: key-revoked' }];
    expect(resolveHitlAuthorization(a, c).reason).toContain('delegation-invalid');
  });
});
