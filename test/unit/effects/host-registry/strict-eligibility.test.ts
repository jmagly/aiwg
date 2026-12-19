// Inventory eligibility shares live administrative ceilings and principal/alias threshold semantics.
import { expect, it } from 'vitest';
import { context } from '../../../fixtures/policy/hitl.js';
import { grantFixture } from '../../../fixtures/effects/build-grant-fixtures.js';
import { historicalAdminEligible, historicalStandardEligible } from '../../../../src/effects/host-registry/strict-eligibility.js';
import type { AuthorizationGrantV2 } from '../../../../src/effects/authorization-grant.js';
function fixture() {
  const c = context();
  c.layers[0].policy!.tiers = { administrative: { categories: ['admin.config.apply'], maxLifetimeSeconds: 3600, threshold: 1 } };
  const grant: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'administrative',
    grantId: 'admin', scope: { categories: ['admin.config.apply'], targets: ['repo:example/testnet', 'workspace:/test'], environments: ['local'], verbs: ['apply'], resources: ['config.json'] },
    constraints: { ...grantFixture().constraints, conditions: [], maxUses: 1 }, createdAt: '2026-10-27T00:45:00Z', expiresAt: '2026-10-27T01:30:00Z',
    actionDigest: `sha256:${'a'.repeat(64)}`, keyId: `sha256:${'b'.repeat(64)}`, delegationRef: 'admin', signer: { keyId: `sha256:${'b'.repeat(64)}`, principal: 'alice' } };
  const entry = { grant, effectId: 'effect-1', recordHash: `sha256:${'c'.repeat(64)}` };
  c.durableAuthorization = { grants: [entry], failures: [], workspaces: ['/test'], uses: {}, digestUses: {} };
  return { c, grant, entry, eligible: () => historicalAdminEligible(entry, c) };
}
it('includes an exact currently eligible administrative approval', () => { expect(fixture().eligible()).toBe(true); });
it.each(['lifetime', 'ceiling', 'threshold', 'consumed', 'policy revoked'] as const)('excludes %s using current live policy', mode => {
  const f = fixture();
  if (mode === 'lifetime') f.grant.createdAt = '2026-10-26T23:00:00Z';
  if (mode === 'ceiling') f.c.layers[0].policy!.tiers = {};
  if (mode === 'threshold') f.c.layers[0].policy!.tiers!.administrative!.threshold = 2;
  if (mode === 'consumed') f.c.durableAuthorization!.digestUses![f.grant.actionDigest!] = 1;
  if (mode === 'policy revoked') f.c.layers[0].policy!.enabled = false;
  expect(f.eligible()).toBe(false);
});
it('refuses ambiguous administrative scope instead of approximating the reapproval list', () => {
  const f = fixture(); f.grant.scope.resources = ['**'];
  expect(f.eligible).toThrow('STRICT_APPROVAL_ELIGIBILITY_UNAVAILABLE');
});
it('accepts a concrete authorized wildcard witness and refuses opaque role history', () => {
  const f = fixture(); f.grant.tier = 'standard'; f.grant.scope.categories = ['repo.read']; f.grant.scope.resources = ['docs/**'];
  expect(historicalStandardEligible(f.entry, f.c)).toBe(true);
  f.grant.scope.resources = [`role:sha256:${'f'.repeat(64)}`];
  expect(() => historicalStandardEligible(f.entry, f.c)).toThrow('canonical role evidence is required');
});
it.each(['eligible', 'revoked', 'expired', 'denied', 'review', 'later category', 'later resource'] as const)('classifies standard %s through the full resolver', mode => {
  const f = fixture(); f.grant.tier = 'standard';
  f.grant.scope = { ...f.grant.scope, categories: ['repo.read'], verbs: ['read'] };
  if (mode === 'revoked') f.c.layers[0].policy!.enabled = false;
  if (mode === 'expired') f.c.layers[0].policy!.expiresAt = '2026-10-26T00:00:00Z';
  if (mode === 'denied') f.c.layers[0].policy!.deny = [{ categories: ['repo.read'] }];
  if (mode === 'review') f.c.layers[0].policy!.requireReview = [{ categories: ['repo.read'] }];
  if (mode === 'later category') f.grant.scope.categories.unshift('admin.config.apply');
  if (mode === 'later resource') {
    f.grant.scope.resources.unshift('denied.json'); f.c.layers[0].policy!.deny = [{ resources: ['denied.json'] }];
  }
  expect(historicalStandardEligible(f.entry, f.c)).toBe(['eligible', 'later category', 'later resource'].includes(mode));
});
