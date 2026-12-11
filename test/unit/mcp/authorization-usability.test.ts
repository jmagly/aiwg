// Regression coverage for #4954 uses real MCP dispatch and temp HOME/settings only.
import { readdir, readFile, writeFile, rm, mkdir, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createServer } from '../../../src/mcp/server.mjs';
import { authorizationElicitationTimeout } from '../../../src/mcp/elicitation.mjs';
import { breakGlassFixture } from '../../helpers/break-glass.js';

const roots: string[] = [];
let client: Client | undefined; let server: any;
afterEach(async () => {
  await client?.close(); await server?.close(); client = undefined; server = undefined;
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function connect(project: string) {
  server = await createServer({ projectDir: project });
  client = new Client({ name: 'authorization-usability', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  const asked = vi.fn().mockResolvedValue({ action: 'decline' });
  client.setRequestHandler(ElicitRequestSchema, asked);
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a);
  return asked;
}

it.each(['standard', 'administrative', 'break-glass'] as const)('names past expiresAt and provides host clock and maximum for %s', async tier => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-10T19:00:00Z'));
  const f = await breakGlassFixture(roots); const asked = await connect(f.project);
  const response: any = await client!.callTool({ name: 'aiwg_authorization_grant_request', arguments: {
    ...f.proposal, tier, expiresAt: '2000-01-01T00:00:00Z',
  } });
  const value = JSON.parse(response.content[0].text);
  expect(response.isError).toBe(true);
  const seconds = tier === 'standard' ? null : tier === 'administrative' ? 3600 : 14400;
  expect(value).toMatchObject({ status: 'not-recorded', reason: 'expires-at-in-past',
    hostTime: '2026-12-10T19:00:00.000Z', maxLifetimeSeconds: seconds,
    maximumExpiresAt: seconds === null ? 'until-revoked' : new Date(Date.now() + seconds * 1000).toISOString() });
  expect(value.message).toContain('expiresAt is in the past');
  expect(value.message).toContain(value.hostTime); expect(value.message).toContain(value.maximumExpiresAt);
  expect(asked).not.toHaveBeenCalled();
});
it.each(['administrative', 'break-glass'] as const)('names an over-limit or indefinite expiresAt for %s before asking', async tier => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-10T19:00:00Z'));
  const f = await breakGlassFixture(roots); const asked = await connect(f.project);
  const maximum = tier === 'administrative' ? 3600 : 14400;
  const before = await readFile(join(f.ledger.paths().segments, 'cli.jsonl'), 'utf8').catch(() => '');
  for (const expiresAt of [new Date(Date.now() + (maximum + 1) * 1000).toISOString(), 'until-revoked']) {
    const response: any = await client!.callTool({ name: 'aiwg_authorization_grant_request', arguments: { ...f.proposal, tier, expiresAt } });
    const value = JSON.parse(response.content[0].text);
    expect(response.isError).toBe(true);
    expect(value).toMatchObject({ reason: 'expires-at-over-limit', hostTime: '2026-12-10T19:00:00.000Z',
      maxLifetimeSeconds: maximum, maximumExpiresAt: new Date(Date.now() + maximum * 1000).toISOString() });
    expect(value.message).toContain('expiresAt exceeds the allowed maximum lifetime');
  }
  expect(asked).not.toHaveBeenCalled();
  expect(await readFile(join(f.ledger.paths().segments, 'cli.jsonl'), 'utf8').catch(() => '')).toBe(before);
});
it('rejects invalid expiry without reflecting arbitrary proposal text', async () => {
  const f = await breakGlassFixture(roots); const asked = await connect(f.project);
  const response: any = await client!.callTool({ name: 'aiwg_authorization_grant_request', arguments: { ...f.proposal, expiresAt: 'private-expiry-canary' } });
  expect(JSON.parse(response.content[0].text).reason).toBe('expires-at-invalid');
  expect(JSON.stringify(response)).not.toContain('private-expiry-canary'); expect(asked).not.toHaveBeenCalled();
});
it('command-run runtime-info leaves a missing catalog and a corrupt catalog unchanged', async () => {
  const f = await breakGlassFixture(roots);
  vi.stubEnv('AIWG_ROOT', resolve('.'));
  const bin = join(f.project, 'bin'); await mkdir(bin);
  await symlink(resolve('bin/aiwg.mjs'), join(bin, 'aiwg'));
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  vi.stubEnv('AIWG_UPDATE_CHECK', 'false');
  await connect(f.project);
  const before = await readdir(join(f.project, '.aiwg'), { recursive: true });
  const response: any = await client!.callTool({ name: 'command-run', arguments: { command: 'runtime-info', project_dir: f.project } });
  expect(response.isError).not.toBe(true);
  const value = JSON.parse(response.content[0].text);
  expect(value.exit_code).toBe(0); expect(value.stdout).toContain('runtime-info --discover');
  expect(await readdir(join(f.project, '.aiwg'), { recursive: true })).toEqual(before);
  // An unreadable catalog must also fail without rewriting it.
  const directory = join(f.project, '.aiwg', 'smiths', 'toolsmith'); await mkdir(directory, { recursive: true });
  const file = join(directory, 'runtime.json'); await writeFile(file, 'malformed-catalog');
  await client!.callTool({ name: 'command-run', arguments: { command: 'runtime-info', project_dir: f.project } });
  expect(await readFile(file, 'utf8')).toBe('malformed-catalog');
});
it('uses a safe default and operator MCP timeout settings', () => {
  vi.stubEnv('AIWG_MCP_AUTHORIZATION_TIMEOUT_MS', undefined);
  expect(authorizationElicitationTimeout()).toBe(60000);
  vi.stubEnv('AIWG_MCP_AUTHORIZATION_TIMEOUT_MS', '180000'); expect(authorizationElicitationTimeout()).toBe(180000);
  expect(authorizationElicitationTimeout(120000)).toBe(120000);
});
it.each(['', 'NaN', 'Infinity', '59999', '90000.5', '2147483648'])('refuses unsafe operator timeout %j at server startup', async value => {
  vi.stubEnv('AIWG_MCP_AUTHORIZATION_TIMEOUT_MS', value);
  await expect(createServer()).rejects.toThrow('AIWG_MCP_AUTHORIZATION_TIMEOUT_MS');
});
