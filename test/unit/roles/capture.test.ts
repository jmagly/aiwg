// Existing native-confirmation host API signs role grants with the pinned principal.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { harness, testKeySeedHex } from '../effects/helpers.js';
import { authorizationRoot, installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { prepareRoleAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../src/policy/authorization-role-capture.js';
import { authorizationReadLedger } from '../../../src/policy/authorization-operations.js';
import { readAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { compileRoleBundle, verifyRoleBundle } from '../../../src/roles/bundle.js';
import { readFileSync } from 'node:fs';
const cleanups: Array<() => void> = [];
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); cleanups.splice(0).forEach(fn => fn()); });
async function setup() {
  const h = harness(); cleanups.push(h.cleanup);
  vi.stubEnv('HOME', h.dir); vi.stubEnv('XDG_CONFIG_HOME', join(h.dir, '.config'));
  vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('AIWG_EFFECT_LEDGER_TEST_KEY', testKeySeedHex('a'));
  await mkdir(join(h.dir, '.aiwg'), { recursive: true });
  await writeFile(join(h.dir, '.aiwg/aiwg.config'), JSON.stringify(emptyConfig()));
  await installAuthorizationRoot(h.dir, authorizationRoot(), new Date().toISOString());
  const proposal = { roleYaml: readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8'),
    agent: 'researcher', repo: 'example/repo', environment: 'local' as const, principal: 'operator@example.test', delegationRef: 'operator-standard', expiresAt: 'until-revoked' };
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
