// Literal role identity cannot be supplied by wildcard or operational permission containment.
import { describe, expect, it } from 'vitest';
import { roleGrantFailure } from '../../../src/security/exact-role-authority.js';
import type { AuthorizationGrantV2 } from '../../../src/effects/authorization-grant.js';
import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';
import { authorizationRoot } from '../../fixtures/effects/authorization-trust.js';
const a = `role:sha256:${'a'.repeat(64)}`;
const b = `role:sha256:${'b'.repeat(64)}`;
function fixture() {
  const scope = authorizationRoot().signed.delegations[0].authorizationScope!;
  scope.resources = [a, 'docs/*']; scope.categories = ['role.change', 'role.assign'];
  const grant: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'standard',
    signer: { principal: 'operator', keyId: `sha256:${'c'.repeat(64)}` }, keyId: `sha256:${'c'.repeat(64)}`,
    delegationRef: 'role-a', actionDigest: `sha256:${'d'.repeat(64)}`,
    scope: { categories: ['role.change', 'role.assign'], resources: [a], verbs: ['compile', 'assign'],
      targets: ['repo:example/repo', 'agent:research', 'workspace:/synthetic'], environments: ['local'] } };
  return { scope, grant };
}
describe('exact role grant shape', () => {
  it('accepts the sole literal digest with operational paths alongside it', () => {
    const { scope, grant } = fixture(); expect(roleGrantFailure(scope, grant)).toBeNull();
  });
  it.each(['different-digest', 'wildcard', 'role-wildcard', 'two-digests', 'ordinary', 'mixed', 'admin', 'verbs', 'resources', 'assignment', 'category-only-role', 'mixed-delegation-tier', 'implicit-categories'])("refuses %s", change => {
    const { scope, grant } = fixture();
    if (change === 'different-digest') grant.scope.resources = [b];
    if (change === 'wildcard') scope.resources.push('*');
    if (change === 'role-wildcard') scope.resources = ['role:*', 'docs/*'];
    if (change === 'two-digests') scope.resources.push(b);
    if (change === 'ordinary') { grant.scope.categories = ['repo.read']; grant.scope.resources = ['docs/a.md']; }
    if (change === 'mixed') grant.scope.categories.push('repo.read');
    if (change === 'mixed-delegation-tier') scope.tiers.push('administrative');
    if (change === 'implicit-categories') scope.categories = ['*'];
    if (change === 'admin') grant.tier = 'administrative';
    if (change === 'verbs') grant.scope.verbs.push('read');
    if (change === 'resources') grant.scope.resources.push('*');
    if (change === 'assignment') grant.scope.targets.push('agent:other');
    if (change === 'category-only-role') { scope.resources = ['*']; grant.scope.resources = ['docs/a.md']; grant.scope.categories = ['repo.read']; }
    expect(roleGrantFailure(scope, grant)).toBe('exact-role-required');
  });
});

it('two literal roles with identical permissions both pass; v3 repeats delegation equality', () => {
  for (const resource of [a, b]) {
    const { scope, grant } = fixture(); scope.resources = [resource, 'docs/*']; grant.scope.resources = [resource];
    expect(roleGrantFailure(scope, grant)).toBeNull();
    const modern = { ...grant, apiVersion: 'authorization-grant.aiwg.io/v3' as const,
      approvalProof: { payloadType: 'application/vnd.aiwg.authorization-approval.v1+json' as const, payload: '', signatures: [] } };
    expect(roleGrantFailure(scope, modern)).toBeNull();
    modern.scope.resources = [resource === a ? b : a];
    expect(roleGrantFailure(scope, modern)).toBe('exact-role-required');
  }
});
