// Signed role fixtures use the real existing ledger and trust-root verifier.
import { readFileSync } from 'node:fs';
import { LedgerSigningKey } from '../../src/effects/keys.js';
import { recordAuthorizationGrant } from '../../src/effects/authorization-store.js';
import { compileAccessRole } from '../../src/roles/compile.js';
import { compileRoleBundle, roleAuthorityScope, roleBindingDigest, type RoleAssignment } from '../../src/roles/bundle.js';
import type { AuthorizationGrantV2 } from '../../src/effects/authorization-grant.js';
import { authorizationRoot, installAuthorizationRoot } from './effects/authorization-trust.js';
import { grantFixture } from './effects/build-grant-fixtures.js';
import { harness, testKey } from '../unit/effects/helpers.js';
export async function signedRoleFixture(name = 'research', at?: string, roleYaml?: string, hostLedger = false, parent?: string) {
  const h = harness(parent);
  if (at) h.clock.now = Date.parse(at);
  const ledger = hostLedger ? h.ledger({ scope: { tenant: 'local', project: 'example/repo', subsystem: 'custom' } }) : h.ledger();
  const source = roleYaml ?? readFileSync(`agentic/code/frameworks/ops-complete/templates/roles/${name}.yaml`, 'utf8');
  const yaml = source.includes('allowed_paths') ? source : source.includes('  restrictions:')
    ? source.replace('  restrictions:', '  restrictions:\n    allowed_paths: [docs]')
    : source + '  restrictions:\n    allowed_paths: [docs]\n';
  const role = compileAccessRole(yaml);
  const assignment: RoleAssignment = { agent: 'researcher', repo: 'example/repo', environment: 'local' };
  const root = authorizationRoot();
  root.signed.delegations[0].authorizationScope = roleAuthorityScope(role, assignment);
  const installed = await installAuthorizationRoot(h.dir, root, ledger.now());
  const keyId = new LedgerSigningKey(testKey('a')).keyid;
  const grant: AuthorizationGrantV2 = { ...grantFixture(), grantId: 'role-assignment', apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'standard',
    createdAt: ledger.now(), expiresAt: new Date(Date.parse(ledger.now()) + 86400_000).toISOString(),
    constraints: { reversible: true, maxImpact: 'low', exclusions: ['secrets', 'destructive', 'production', 'policy-override'], conditions: [] },
    keyId, signer: { keyId, principal: 'operator@example.test' }, delegationRef: 'operator-standard',
    actionDigest: roleBindingDigest(role, assignment, h.dir),
    scope: { categories: ['role.change', 'role.assign'], resources: [`role:${role.digest}`], environments: ['local'], verbs: ['compile', 'assign'],
      targets: [`repo:${assignment.repo}`, `agent:${assignment.agent}`, `workspace:${h.dir}`] },
    provenance: { ...grantFixture().provenance, nativeEventRef: 'native-role-accept' },
    grantedBy: { ...grantFixture().grantedBy, authenticationRef: 'mcp-elicitation:session:native-role-accept' } };
  try {
    await recordAuthorizationGrant(ledger, grant);
    const bundle = await compileRoleBundle(ledger, yaml, assignment, grant.grantId);
    return { h, ledger, installed, yaml, role, assignment, grant, bundle };
  } catch (error) { h.cleanup(); throw error; }
}
