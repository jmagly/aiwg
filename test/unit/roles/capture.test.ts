// Existing native-confirmation host API signs role grants with the pinned principal.
import { installAccountSigning } from '../../helpers/account-signing.js';
import { recordIntent } from '../../../src/effects/ledger.js';
import { authorizationGrantIdentity } from '../../../src/effects/authorization-grant.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { canonicalJson } from '../../../src/security/artifact-trust.js';
import { compileAccessRole } from '../../../src/roles/compile.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { harness, testKeySeedHex } from '../effects/helpers.js';
import { authorizationRoot, installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { prepareRoleAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../src/policy/authorization-role-capture.js';
import { authorizationReadLedger } from '../../../src/policy/authorization-operations.js';
import { readAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { compileRoleBundle, roleAuthorityScope, verifyRoleBundle } from '../../../src/roles/bundle.js';
import { readFileSync } from 'node:fs';
const cleanups: Array<() => void> = [];
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); cleanups.splice(0).forEach(fn => fn()); });
async function setup() {
  const h = harness(); cleanups.push(h.cleanup);
  vi.stubEnv('HOME', h.dir); vi.stubEnv('XDG_CONFIG_HOME', join(h.dir, '.config'));
  vi.stubEnv('NODE_ENV', 'test'); installAccountSigning(testKeySeedHex('a'));
  await mkdir(join(h.dir, '.aiwg'), { recursive: true });
  await writeFile(join(h.dir, '.aiwg/aiwg.config'), JSON.stringify(emptyConfig()));
  const proposal = { roleYaml: readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8').replace('  restrictions:', '  restrictions:\n    allowed_paths: [docs]'),
    agent: 'researcher', repo: 'example/repo', environment: 'local' as const, principal: 'operator@example.test', delegationRef: 'operator-standard', expiresAt: 'until-revoked' };
  const root = authorizationRoot();
  root.signed.delegations[0].authorizationScope = roleAuthorityScope(compileAccessRole(proposal.roleYaml), proposal);
  await installAuthorizationRoot(h.dir, root, new Date().toISOString());
  return { h, proposal };
}
it('records nothing on decline, then signs exactly the native-confirmed role and assignment', async () => {
  const { h, proposal } = await setup();
  const { grant, question } = await prepareRoleAuthorizationGrant(h.dir, proposal, { id: 'human', sessionId: 'synthetic' });
  expect(question).toContain(proposal.roleYaml); expect(question).toContain('researcher'); expect(grant.tier).toBe('standard');
  await expect(recordConfirmedAuthorizationGrant(h.dir, grant, 'native-1', { action: 'decline' })).rejects.toThrow('Native confirmation required');
  const ledger = await authorizationReadLedger(h.dir); expect((await readAuthorizationGrants(ledger)).grants).toEqual([]);
  await recordConfirmedAuthorizationGrant(h.dir, grant, 'native-1', { action: 'accept', content: { confirm: 'confirm' } });
  const bundle = await compileRoleBundle(ledger, proposal.roleYaml, proposal, grant.grantId);
  expect((await verifyRoleBundle(ledger, bundle, { agent: proposal.agent, repo: proposal.repo, environment: proposal.environment })).name).toBe('research');
});
it('never asks or records when a role is wider than the existing delegation', async () => {
  const { h, proposal } = await setup();
  const root = authorizationRoot(); root.signed.delegations[0].authorizationScope!.categories = ['repo.read'];
  await installAuthorizationRoot(h.dir, root, new Date().toISOString());
  await expect(prepareRoleAuthorizationGrant(h.dir, proposal, { id: 'human', sessionId: 'synthetic' })).rejects.toThrow('authorization-tier-unavailable');
  expect((await readAuthorizationGrants(await authorizationReadLedger(h.dir))).grants).toEqual([]);
});

it.each([false, true])('refuses digest B under literal delegation A at capture and generic final signing (wildcard=%s)', async wildcard => {
  const { h, proposal } = await setup();
  const roleA = compileAccessRole(proposal.roleYaml);
  const b = { ...proposal, roleYaml: proposal.roleYaml + '# different exact role bytes\n' };
  const roleB = compileAccessRole(b.roleYaml);
  const root = authorizationRoot();
  root.signed.delegations[0].authorizationScope = roleAuthorityScope(roleB, b);
  await installAuthorizationRoot(h.dir, root, new Date().toISOString());
  const { grant } = await prepareRoleAuthorizationGrant(h.dir, b, { id: 'human', sessionId: 'synthetic' });
  root.signed.delegations[0].authorizationScope = roleAuthorityScope(roleA, proposal);
  if (wildcard) root.signed.delegations[0].authorizationScope!.resources.push('*');
  await installAuthorizationRoot(h.dir, root, new Date().toISOString());
  await expect(prepareRoleAuthorizationGrant(h.dir, b, { id: 'human', sessionId: 'synthetic' })).rejects.toThrow('authorization-tier-unavailable');
  h.clock.now = Date.now();
  const ledger = h.ledger();
  await expect(recordIntent(ledger, { ...authorizationGrantIdentity(grant.grantId), authorizationGrant: grant,
    payloadDigest: payloadDigest(canonicalJson(grant)) })).rejects.toThrow('exact-role-required');
  expect((await readAuthorizationGrants(ledger)).grants).toEqual([]);
});
it('captures two literal roles with identical docs permissions independently', async () => {
  const { h, proposal } = await setup();
  const second = { ...proposal, roleYaml: proposal.roleYaml.replace('name: research', 'name: other-research'), delegationRef: 'second' };
  const root = authorizationRoot();
  root.signed.delegations[0].authorizationScope = roleAuthorityScope(compileAccessRole(proposal.roleYaml), proposal);
  const other = structuredClone(root.signed.delegations[0]); other.id = 'second';
  other.authorizationScope = roleAuthorityScope(compileAccessRole(second.roleYaml), second);
  root.signed.delegations.push(other);
  await installAuthorizationRoot(h.dir, root, new Date().toISOString());
  for (const p of [proposal, second]) {
    const { grant } = await prepareRoleAuthorizationGrant(h.dir, p, { id: 'human', sessionId: 'synthetic' });
    await recordConfirmedAuthorizationGrant(h.dir, grant, 'native-' + p.delegationRef, { action: 'accept', content: { confirm: 'confirm' } });
    const ledger = await authorizationReadLedger(h.dir);
    expect(await compileRoleBundle(ledger, p.roleYaml, p, grant.grantId)).toMatchObject({ delegationRef: p.delegationRef });
  }
});
