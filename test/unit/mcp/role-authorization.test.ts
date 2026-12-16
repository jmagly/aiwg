import '../../helpers/account-signing.js';
import { installRegisteredAccountSigning } from '../../helpers/registered-source-signing.js';
// Native MCP confirmation cannot be replaced by model-supplied approval fields.
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createServer } from '../../../src/mcp/server.mjs';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { readAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { authorizationReadLedger } from '../../../src/policy/authorization-operations.js';
import { authorizationRoot, installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { harness, testKeySeedHex } from '../effects/helpers.js';
import { compileAccessRole } from '../../../src/roles/compile.js';
import { roleAuthorityScope } from '../../../src/roles/bundle.js';
let cleanup: (() => void) | undefined; let client: Client; let server: any;
afterEach(async () => { await client?.close(); await server?.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); cleanup?.(); });
async function connect(form = true) {
  const h = harness(); cleanup = h.cleanup;
  vi.stubEnv('HOME', h.dir); vi.stubEnv('XDG_CONFIG_HOME', join(h.dir, '.config'));
  vi.stubEnv('NODE_ENV', 'test'); installRegisteredAccountSigning(testKeySeedHex('a'));
  await mkdir(join(h.dir, '.aiwg'), { recursive: true }); await writeFile(join(h.dir, '.aiwg/aiwg.config'), JSON.stringify(emptyConfig()));
  const proposal = { roleYaml: readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8').replace('  restrictions:', '  restrictions:\n    allowed_paths: [docs]'),
    agent: 'researcher', repo: 'example/repo', environment: 'local' as const, principal: 'operator@example.test', delegationRef: 'operator-standard', expiresAt: 'until-revoked' };
  const root = authorizationRoot();
  root.signed.delegations[0].authorizationScope = roleAuthorityScope(compileAccessRole(proposal.roleYaml), proposal);
  await installAuthorizationRoot(h.dir, root, new Date().toISOString());
  const questions: string[] = []; let response: any = { action: 'accept', content: { confirm: 'confirm' } };
  server = await createServer({ projectDir: h.dir });
  client = new Client({ name: 'synthetic-role-client', version: '1' }, { capabilities: form ? { elicitation: { form: {} } } : {} });
  if (form) client.setRequestHandler(ElicitRequestSchema, async request => { questions.push(request.params.message); return response; });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = (args: any = proposal) => client.callTool({ name: 'aiwg_role_grant_request', arguments: args });
  return { h, proposal, call, questions, respond: (value: any) => { response = value; } };
}
it('only records a signer-bound standard grant after explicit native acceptance', async () => {
  const f = await connect();
  f.respond({ action: 'decline' });
  const declined: any = await f.call();
  expect(JSON.parse(declined.content[0].text)).toEqual({ status: 'declined', reason: 'user-declined' });
  expect((await readAuthorizationGrants(await authorizationReadLedger(f.h.dir))).grants).toEqual([]);
  f.respond({ action: 'accept', content: { confirm: 'confirm' } });
  const result: any = await f.call(); expect(result.isError).not.toBe(true);
  const entries = (await readAuthorizationGrants(await authorizationReadLedger(f.h.dir))).grants;
  expect(entries).toHaveLength(1); expect(entries[0].grant.scope.categories).toEqual(['role.change', 'role.assign']); expect(entries[0].grant).toMatchObject({ tier: 'standard', signer: { principal: 'operator@example.test' } });
  expect(f.questions[0]).toContain(f.proposal.roleYaml);
  const denied: any = await f.call({ ...f.proposal, confirmed: true }); expect(denied.isError).toBe(true);
  expect(f.questions).toHaveLength(2);
});
it('refuses unsupported clients and wider or malformed proposals without creating authority', async () => {
  const f = await connect(false);
  const result: any = await f.call(); expect(result.content[0].text).toContain('form-elicitation-required');
  expect((await readAuthorizationGrants(await authorizationReadLedger(f.h.dir))).grants).toEqual([]);
});

it('keeps role form summary first and uses the operator confirmation timeout', async () => {
  vi.stubEnv('AIWG_MCP_AUTHORIZATION_TIMEOUT_MS', '180000');
  const f = await connect(); const elicit = vi.spyOn(server.server, 'elicitInput');
  const result: any = await f.call(); expect(result.isError).not.toBe(true);
  expect(elicit.mock.calls[0][1]).toMatchObject({ timeout: 180000 });
  const summary = f.questions[0].split('\n').slice(0, 3);
  expect(summary[0]).toContain('Tier: standard. Action: role.change, role.assign');
  expect(summary[1]).toMatch(/^Action digest: sha256:[a-f0-9]{64}\.$/);
  expect(summary[2]).toBe('Expiry: until-revoked. Uses: unlimited.');
});
it.each([{ action: 'accept', content: { confirm: 'decline' } }, { action: 'cancel' }])('does not confuse role refusal %j with missing forms', async response => {
  const f = await connect(); f.respond(response);
  const result: any = await f.call();
  expect(JSON.parse(result.content[0].text)).toEqual(response.action === 'cancel'
    ? { status: 'not-recorded', reason: 'native-confirmation-required' } : { status: 'declined', reason: 'user-declined' });
  expect((await readAuthorizationGrants(await authorizationReadLedger(f.h.dir))).grants).toEqual([]);
});
it('returns actionable host-clock diagnostics for a past role expiry', async () => {
  const f = await connect(); const result: any = await f.call({ ...f.proposal, expiresAt: '2000-01-01T00:00:00Z' });
  const refusal = JSON.parse(result.content[0].text);
  expect(result.isError).toBe(true);
  expect(refusal).toMatchObject({ reason: 'expires-at-in-past', maximumExpiresAt: 'until-revoked', maxLifetimeSeconds: null });
  expect(refusal.message).toContain('expiresAt is in the past'); expect(Number.isFinite(Date.parse(refusal.hostTime))).toBe(true);
  expect(f.questions).toEqual([]);
});
it('keeps malformed role errors redacted and records no authority', async () => {
  const f = await connect();
  const result: any = await f.call({ ...f.proposal, roleYaml: 'private-role-canary: [malformed' });
  expect(result.isError).toBe(true);
  expect(JSON.parse(result.content[0].text)).toEqual({ status: 'not-recorded', reason: 'invalid-role-or-confirmation-unavailable' });
  expect(JSON.stringify(result)).not.toContain('private-role-canary'); expect(f.questions).toEqual([]);
  expect((await readAuthorizationGrants(await authorizationReadLedger(f.h.dir))).grants).toEqual([]);
});
it('names unavailable authority for a role wider than its delegation before eliciting', async () => {
  const f = await connect();
  const root = authorizationRoot(); root.signed.delegations[0].authorizationScope!.categories = ['repo.read'];
  await installAuthorizationRoot(f.h.dir, root, new Date().toISOString());
  const result: any = await f.call();
  expect(result.isError).toBe(true);
  expect(JSON.parse(result.content[0].text)).toEqual({ status: 'not-recorded', reason: 'authorization-tier-unavailable' });
  expect(f.questions).toEqual([]);
  expect((await readAuthorizationGrants(await authorizationReadLedger(f.h.dir))).grants).toEqual([]);
});
