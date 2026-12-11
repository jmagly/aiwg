import { describe, expect, it } from 'vitest';
import { context } from '../../fixtures/policy/hitl.js';
import { resolveHitlAuthorization } from '../../../src/policy/hitl.js';
import type { HitlAction } from '../../../src/policy/hitl-types.js';
import type { AuthorizationGrantV2 } from '../../../src/effects/authorization-grant.js';
import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';

function fixture() {
  const c = context();
  c.layers[0].policy!.tiers = { 'break-glass': { categories: ['admin.rule.write'], threshold: 2,
    notifications: [{ type: 'activity-log' }] } };
  const a: HitlAction = { category: 'admin.rule.write', repo: 'example/testnet', target: 'repo:example/testnet', environment: 'local',
    verb: 'write', resources: ['rules/repair.md'], reversible: true, impact: 'low', inputDigest: `sha256:${'a'.repeat(64)}` };
  const g: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'break-glass',
    constraints: { ...grantFixture().constraints, conditions: [], maxUses: 1 },
    actionDigest: a.inputDigest!, reason: 'Repair blocked policy', reviewRequiredBy: '2026-10-27T02:00:00Z',
    keyId: `sha256:${'b'.repeat(64)}`, signer: { keyId: `sha256:${'b'.repeat(64)}`, principal: 'alice' }, delegationRef: 'emergency',
    createdAt: '2026-10-27T00:00:00Z', expiresAt: '2026-10-27T02:00:00Z',
    scope: { categories: [a.category], targets: [a.target!, 'workspace:/test'], environments: ['local'], verbs: ['write'], resources: ['rules/**'] } };
  c.durableAuthorization = { failures: [], grants: [{ grant: g, effectId: 'effect-alice', recordHash: `sha256:${'c'.repeat(64)}` }], workspaces: ['/test'], uses: {} };
  return { c, a, g };
}
describe('break-glass threshold and policy bounds', () => {
  it('requires independent keys, principals and independence groups for m-of-n', () => {
    const { c, a, g } = fixture(); expect(resolveHitlAuthorization(a, c).reason).toContain('threshold-not-met:1/2');
    const second = structuredClone(g); second.grantId = 'second';
    c.durableAuthorization!.grants.push({ grant: second, effectId: 'effect-bob', recordHash: `sha256:${'d'.repeat(64)}` });
    expect(resolveHitlAuthorization(a, c).reason).toContain('threshold-not-met:1/2');
    second.signer.principal = 'bob'; second.keyId = second.signer.keyId = `sha256:${'e'.repeat(64)}`;
    c.durableAuthorization!.principalGroups = { alice: 'same', bob: 'same' };
    expect(resolveHitlAuthorization(a, c).reason).toContain('threshold-not-met:1/2');
    c.durableAuthorization!.principalGroups.bob = 'independent';
    expect(resolveHitlAuthorization(a, c)).toMatchObject({ decision: 'auto-authorized', tier: 'break-glass', authorizationGrants: [{ grantId: g.grantId }, { grantId: 'second' }] });
  });
  it('needs every governing layer and the tightest ceiling, while platform prompts remain authoritative', () => {
    const { c, a } = fixture(); c.layers[0].policy!.tiers!['break-glass']!.threshold = 1;
    expect(resolveHitlAuthorization(a, c).decision).toBe('auto-authorized');
    c.layers.push({ source: 'member' }); expect(resolveHitlAuthorization(a, c).reason).toContain('ceiling-missing'); c.layers.pop();
    c.layers[0].policy!.tiers!['break-glass']!.maxLifetimeSeconds = 1;
    expect(resolveHitlAuthorization(a, c).reason).toContain('lifetime-exceeded');
    c.platform = 'deny'; expect(resolveHitlAuthorization(a, c)).toMatchObject({ decision: 'deny', reason: 'platform-constraint' });
    c.platform = 'escalate'; expect(resolveHitlAuthorization(a, c)).toMatchObject({ decision: 'escalate', reason: 'platform-constraint' });
  });
});
