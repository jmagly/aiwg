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
let cleanup: (() => void) | undefined; let client: Client; let server: any;
afterEach(async () => { await client?.close(); await server?.close(); vi.unstubAllEnvs(); cleanup?.(); });
async function connect(form = true) {
  const h = harness(); cleanup = h.cleanup;
  vi.stubEnv('HOME', h.dir); vi.stubEnv('XDG_CONFIG_HOME', join(h.dir, '.config'));
  vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('AIWG_EFFECT_LEDGER_TEST_KEY', testKeySeedHex('a'));
  await mkdir(join(h.dir, '.aiwg'), { recursive: true }); await writeFile(join(h.dir, '.aiwg/aiwg.config'), JSON.stringify(emptyConfig()));
  await installAuthorizationRoot(h.dir, authorizationRoot(), new Date().toISOString());
  const questions: string[] = []; let response: any = { action: 'accept', content: { confirm: 'confirm' } };
  server = await createServer({ projectDir: h.dir });
  client = new Client({ name: 'synthetic-role-client', version: '1' }, { capabilities: form ? { elicitation: { form: {} } } : {} });
  if (form) client.setRequestHandler(ElicitRequestSchema, async request => { questions.push(request.params.message); return response; });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const proposal = { roleYaml: readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8'),
    agent: 'researcher', repo: 'example/repo', environment: 'local', principal: 'operator@example.test', delegationRef: 'operator-standard', expiresAt: 'until-revoked' };
  const call = (args: any = proposal) => client.callTool({ name: 'aiwg_role_grant_request', arguments: args });
  return { h, proposal, call, questions, respond: (value: any) => { response = value; } };
}
it('only records a signer-bound standard grant after explicit native acceptance', async () => {
  const f = await connect();
  f.respond({ action: 'decline' }); await f.call();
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
