// Use the existing native role tool over the repository's SDK in-memory transport pattern, with a real operator form handler.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { impl, requireCase } from './qualification-api.mjs';
import { hash } from './qualification-evidence.mjs';
export async function nativeCapture(ctx, label, options = {}) {
  const { registerRoleAuthorizationTool } = await impl('mcp/tools/role-authorization.mjs');
  const server = new McpServer({ name: 'aiwg-piv-qualification', version: '1' });
  const client = new Client({ name: 'aiwg-piv-operator-terminal', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  registerRoleAuthorizationTool(server, { projectRoot: ctx.options.workspace, authorizationApi: name => impl(`policy/${name}.js`),
    reply: value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] }), authorizationTimeoutMs: 180000 });
  let prompts = 0;
  client.setRequestHandler(ElicitRequestSchema, async request => {
    prompts++; ctx.report.vectors.push({ name: `${label}-native-prompt`, digest: hash(request.params.message) });
    requireCase(request.params.mode === 'form' && request.params.requestedSchema.properties.confirm, 'PIV_NATIVE_FORM_REQUIRED');
    const choice = await ctx.ask(`${request.params.message}\nNative form: confirm or decline: `);
    return choice === 'confirm' ? { action: 'accept', content: { confirm: 'confirm' } } : { action: 'decline' };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const result = await client.callTool({ name: 'aiwg_role_grant_request', arguments: { roleYaml: ctx.roleYaml, ...ctx.assignment,
      principal: ctx.principal, delegationRef: ctx.delegation, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } }, undefined,
    { timeout: 180000, ...(options.signal ? { signal: options.signal } : {}) });
    const value = JSON.parse(result.content[0].text); return { ...value, prompts };
  } finally { await client.close(); await server.close(); }
}
export async function grants(ctx) {
  const { effectSession, openLedger } = await impl('effects/host.js');
  const { readAuthorizationGrants } = await impl('effects/authorization-store.js');
  const ledger = openLedger(await effectSession(ctx.options.workspace, 'custom'));
  const result = await readAuthorizationGrants(ledger);
  requireCase(result.failures.length === 0, 'PIV_GRANT_STORE_INVALID'); return { ledger, entries: result.grants };
}
