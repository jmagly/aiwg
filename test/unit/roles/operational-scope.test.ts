import { expect, it } from 'vitest';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
import { readAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { resolveHitlAuthorization } from '../../../src/policy/hitl.js';

it('a signed role approval never grants operational effect authority', async () => {
  const f = await signedRoleFixture();
  try {
    expect(f.grant.scope.categories).toEqual(['role.change', 'role.assign']);
    expect(f.grant.scope.resources).toEqual(['role:' + f.role.digest]);
    const grants = await readAuthorizationGrants(f.ledger);
    for (const category of ['repo.read', 'repo.edit', 'test.run']) {
      const result = resolveHitlAuthorization({ category, repo: f.assignment.repo, environment: 'local',
        resources: ['README.md'], reversible: true, impact: 'low', verb: 'compile', actor: f.assignment.agent, inputDigest: f.role.digest },
      { now: f.ledger.now(), layers: [], durableAuthorization: { ...grants, workspaces: [f.h.dir], uses: {} } });
      expect(result.decision).not.toBe('auto-authorized');
    }
  } finally { f.h.cleanup(); }
});
