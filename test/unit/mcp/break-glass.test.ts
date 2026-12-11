// Exercise actual server-native confirmation rather than accepting model-supplied evidence.
import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createServer } from '../../../src/mcp/server.mjs';
import { breakGlassFixture } from '../../helpers/break-glass.js';
import { readAuthorizationGrants } from '../../../src/effects/authorization-store.js';

const roots: string[] = [];
let server: any;
let client: Client | undefined;
beforeEach(() => { vi.stubEnv('AIWG_BREAK_GLASS_TEST_SECRET', 'synthetic'); vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 }))); });
afterEach(async () => { await client?.close(); await server?.close(); client = undefined; server = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe('break-glass native MCP confirmation', () => {
  it.each([true, false])('records only when a native form client confirms (form support %s)', async supportsForm => {
    const f = await breakGlassFixture(roots);
    server = await createServer({ projectDir: f.project });
    client = new Client({ name: 'synthetic-native-human', version: '1' }, { capabilities: supportsForm ? { elicitation: { form: {} } } : {} });
    const questions: string[] = [];
    if (supportsForm) client.setRequestHandler(ElicitRequestSchema, async request => {
      questions.push(request.params.message); return { action: 'accept', content: { confirm: 'confirm' } };
    });
    const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a);
    const result = await client.callTool({ name: 'aiwg_authorization_grant_request', arguments: f.proposal });
    expect((await readAuthorizationGrants(f.ledger)).grants).toHaveLength(supportsForm ? 1 : 0);
    if (supportsForm) {
      expect(questions).toHaveLength(1); expect(questions[0]).toContain(f.proposal.reason);
      expect(questions[0]).toContain('Review opens'); expect(result.isError).not.toBe(true);
    } else expect(result.isError).toBe(true);
  });
});
