// Fault-injected MCP form schemas and grant-store failures are rejected before any operator PIN operation.
import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ apis: {} as Record<string, any> }));
vi.mock('../../../tools/security/piv/qualification-api.mjs', async original => ({ ...await original<any>(), impl: async (name: string) => state.apis[name] }));
import { nativeCapture, grants } from '../../../tools/security/piv/qualification-native.mjs';
import { operatorContext } from '../../../tools/security/piv/qualification-operator.mjs';
beforeEach(() => { state.apis = {}; });
it('rejects an MCP form missing the expected native confirmation field', async () => {
  state.apis['mcp/tools/role-authorization.mjs'] = { registerRoleAuthorizationTool: (server: any) => {
    server.registerTool('aiwg_role_grant_request', { inputSchema: {} }, async () => {
      const result = await server.server.elicitInput({ mode: 'form', message: 'Synthetic public schema fault',
        requestedSchema: { type: 'object', properties: { other: { type: 'string' } } } });
      return { content: [{ type: 'text', text: JSON.stringify({ status: 'recorded', result }) }] };
    });
  } };
  const ask = vi.fn().mockResolvedValue('confirm');
  const ctx = { options: { workspace: '/synthetic' }, roleYaml: 'public role', assignment: { agent: 'agent', repo: 'repo', environment: 'local' },
    principal: 'human', delegation: 'role', report: { vectors: [] }, ask };
  await expect(nativeCapture(ctx, 'invalid-form')).rejects.toThrow(); expect(ask).not.toHaveBeenCalled();
});
it('refuses an invalid verified grant store instead of asserting zero grants', async () => {
  state.apis['effects/host.js'] = { effectSession: async () => ({}), openLedger: () => ({}) };
  state.apis['effects/authorization-store.js'] = { readAuthorizationGrants: async () => ({ grants: [], failures: [{ reason: 'ledger-invalid' }] }) };
  await expect(grants({ options: { workspace: '/synthetic' } })).rejects.toThrow('PIV_GRANT_STORE_INVALID');
});
it.each(['SECRET_CANARY', '-1,0', '1', '1,2,3', '100,0', '1,0\n'])('rejects malformed public PIN/touch counts %j', async input => {
  state.apis['effects/host-registry/terminal.js'] = { terminalPrompt: async () => input };
  const ctx = await operatorContext(); await expect(ctx.counts('test')).rejects.toThrow('PIV_COUNTS_INVALID');
});
it('accepts and separates numeric operator observations', async () => {
  state.apis['effects/host-registry/terminal.js'] = { terminalPrompt: async () => '1,0' };
  expect(await (await operatorContext()).counts('test')).toEqual({ pinPrompts: 1, touches: 0 });
});
