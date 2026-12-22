// Fault-injected MCP form schemas and grant-store failures are rejected before any operator PIN operation.
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
it.each(['SECRET_CANARY', '-1,0', '1', '1,2,3', '100,0', '1,0\n', ''])('rejects malformed public PIN/touch counts %j after three attempts', async input => {
  const terminalPrompt = vi.fn(async () => input);
  state.apis['effects/host-registry/terminal.js'] = { terminalPrompt };
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const ctx = await operatorContext(); await expect(ctx.counts('test')).rejects.toThrow('PIV_COUNTS_INVALID');
  expect(terminalPrompt).toHaveBeenCalledTimes(3);
  expect(stderr.mock.calls.flat().join('')).not.toContain('SECRET_CANARY');
  stderr.mockRestore();
});
it('re-asks after a mistyped count instead of ending the run', async () => {
  const terminalPrompt = vi.fn().mockResolvedValueOnce('1 1').mockResolvedValueOnce('1,1');
  state.apis['effects/host-registry/terminal.js'] = { terminalPrompt };
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  expect(await (await operatorContext()).counts('test')).toEqual({ pinPrompts: 1, touches: 1 });
  expect(terminalPrompt).toHaveBeenCalledTimes(2);
  stderr.mockRestore();
});
it.each(['1, 1', ' 1,1 ', '1 ,1'])('accepts spaces around the comma: %j', async input => {
  state.apis['effects/host-registry/terminal.js'] = { terminalPrompt: async () => input };
  expect(await (await operatorContext()).counts('test')).toEqual({ pinPrompts: 1, touches: 1 });
});
it('accepts and separates numeric operator observations', async () => {
  state.apis['effects/host-registry/terminal.js'] = { terminalPrompt: async () => '1,0' };
  expect(await (await operatorContext()).counts('test')).toEqual({ pinPrompts: 1, touches: 0 });
});
describe('keyword confirmations', () => {
  const prompt = (...answers: string[]) => {
    const terminalPrompt = vi.fn(); for (const a of answers) terminalPrompt.mockResolvedValueOnce(a);
    state.apis['effects/host-registry/terminal.js'] = { terminalPrompt }; return terminalPrompt;
  };
  it('re-asks a mistyped keyword and continues on the exact word', async () => {
    const terminalPrompt = prompt('123456', 'boundary');
    await expect((await operatorContext()).confirm('Sign the boundary vector', 'boundary')).resolves.toBeUndefined();
    expect(terminalPrompt).toHaveBeenCalledTimes(2);
  });
  it('stops at once on decline', async () => {
    const terminalPrompt = prompt('decline');
    await expect((await operatorContext()).confirm('x', 'boundary')).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
    expect(terminalPrompt).toHaveBeenCalledTimes(1);
  });
  it('refuses after three wrong answers', async () => {
    const terminalPrompt = prompt('1,1', 'Boundary', 'boundary ');
    await expect((await operatorContext()).confirm('x', 'boundary')).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
    expect(terminalPrompt).toHaveBeenCalledTimes(3);
  });
});
