import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';
import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { compileRoleBundle, verifyRoleBundle, assertRoleDelegation } from '../../../src/roles/bundle.js';
import { readAuthorizationGrants, recordAuthorizationGrant } from '../../../src/effects/authorization-store.js';
import { authorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach(fn => fn()); });
async function fixture() { const f = await signedRoleFixture(); cleanups.push(f.h.cleanup); return f; }
describe('signed standard-tier role bundles', () => {
  it('binds exact YAML, signer, delegation, assignment and signed ledger record', async () => {
    const f = await fixture();
    expect(await verifyRoleBundle(f.ledger, f.bundle, f.assignment)).toEqual(f.role);
    expect(f.bundle.signer).toEqual(f.grant.signer);
    expect((await readAuthorizationGrants(f.ledger)).grants).toHaveLength(1);
  });
  it.each(['yaml', 'digest', 'signer', 'delegation', 'record', 'agent', 'repo', 'environment', 'workspace', 'extra'])('fails verification on %s tampering', async field => {
    const f = await fixture(); const bundle: any = structuredClone(f.bundle);
    if (field === 'yaml') bundle.roleYaml += '# tampered\n';
    if (field === 'digest') bundle.roleDigest = `sha256:${'f'.repeat(64)}`;
    if (field === 'signer') bundle.signer.principal = 'attacker';
    if (field === 'delegation') bundle.delegationRef = 'other';
    if (field === 'record') bundle.recordHash = `sha256:${'f'.repeat(64)}`;
    if (field === 'agent') bundle.assignment.agent = 'other';
    if (field === 'repo') bundle.assignment.repo = 'other/repo';
    if (field === 'environment') bundle.assignment.environment = 'test';
    if (field === 'workspace') bundle.workspace = '/other';
    if (field === 'extra') bundle.agentApproved = true;
    await expect(verifyRoleBundle(f.ledger, bundle, f.assignment)).rejects.toThrow('Role');
  });
  it('requires a fresh standard grant for role edits and assignments', async () => {
    const f = await fixture();
    await expect(compileRoleBundle(f.ledger, f.yaml + '# change\n', f.assignment, f.grant.grantId)).rejects.toThrow('does not bind');
    await expect(compileRoleBundle(f.ledger, f.yaml, { ...f.assignment, agent: 'other' }, f.grant.grantId)).rejects.toThrow('does not bind');
  });
  it('refuses revoked and expired grants', async () => {
    const f = await fixture();
    const revoke = { ...f.grant, grantId: 'role-revocation', revokes: f.grant.grantId,
      revocation: { state: 'revoked' as const, revokedAt: f.ledger.now(), decisionEventId: f.role.digest } };
    await recordAuthorizationGrant(f.ledger, revoke);
    await expect(verifyRoleBundle(f.ledger, f.bundle, f.assignment)).rejects.toThrow('active signer-bound grant');
    f.h.clock.advance(365 * 86400000);
    await expect(verifyRoleBundle(f.ledger, f.bundle, f.assignment)).rejects.toThrow();
  });
  it('invalidates a bundle when its ledger bytes or pinned trust state change', async () => {
    const f = await fixture();
    const file = f.installed.stateFile; const before = await readFile(file, 'utf8');
    const state = JSON.parse(before); state.rootSha256 = '0'.repeat(64); await writeFile(file, JSON.stringify(state));
    await expect(verifyRoleBundle(f.ledger, f.bundle, f.assignment)).rejects.toThrow('ledger invalid');
    await writeFile(file, before);
    const segment = `${f.ledger.paths().segments}/writer-a.jsonl`;
    const bytes = await readFile(segment, 'utf8'); await writeFile(segment, bytes.replace('recordHash', 'changedHash'));
    await expect(verifyRoleBundle(f.ledger, f.bundle, f.assignment)).rejects.toThrow('ledger invalid');
  });
  it.each(['categories', 'repos', 'resources', 'environments', 'tiers'] as const)('escalates wider %s to the unavailable administrative tier', async field => {
    const f = await fixture(); const root = authorizationRoot(); root.signed.version++;
    if (field === 'tiers') root.signed.delegations[0].authorizationScope!.tiers = ['administrative'];
    else root.signed.delegations[0].authorizationScope![field] = ['narrow'];
    // Root tier ceiling must contain the narrowed delegation too.
    root.signed.root.authorizationScope!.tiers = ['standard', 'administrative'];
    await f.installed.transition(root, f.ledger.now());
    await expect(assertRoleDelegation(f.ledger, f.role, f.assignment, 'operator-standard')).rejects.toThrow('authorization-tier-unavailable');
  });
});


it('refuses attempted v1 role use because signer-bound role evidence is absent', async () => {
  const f = await fixture();
  const legacy = { ...grantFixture(), grantId: 'legacy-role', scope: structuredClone(f.grant.scope) };
  await recordAuthorizationGrant(f.ledger, legacy);
  await expect(compileRoleBundle(f.ledger, f.yaml, f.assignment, legacy.grantId)).rejects.toThrow('active signer-bound grant required');
});
