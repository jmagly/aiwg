import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectGrokBuildNative } from '../../../src/mcp/grok-build-config.mjs';

const mocks = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock('node:child_process', () => ({ spawnSync: mocks.spawnSync }));
const roots: string[] = [];
afterEach(async () => {
  vi.resetAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('Grok MCP doctor payload health (#4896)', () => {
  it.each([
    { healthy: true, status: 0, expected: 'configured' },
    { healthy: false, status: 0, expected: 'unhealthy' },
    { healthy: true, status: 1, expected: 'unhealthy' },
  ])('reports $expected for healthy=$healthy, exit=$status', async ({ healthy, status, expected }) => {
    const root = await mkdtemp(join(tmpdir(), 'aiwg-grok-doctor-'));
    roots.push(root);
    const configPath = join(root, 'config.toml');
    await writeFile(configPath, '# >>> AIWG-managed Grok MCP: aiwg\n[mcp_servers.aiwg]\ncommand="aiwg"\n');
    mocks.spawnSync.mockImplementation((_binary, args: string[]) => ({
      status: args[1] === 'doctor' ? status : 0,
      stdout: JSON.stringify(args[1] === 'doctor' ? { name: 'aiwg', healthy } : { mcpServers: [{ name: 'aiwg' }] }),
      stderr: '',
    }));
    const result = await inspectGrokBuildNative({ projectDir: root, configPath, binary: 'fake-grok' });
    expect(result.mcp).toBe(expected);
    expect(result.diagnostics).toEqual(expected === 'configured' ? [] : [
      status ? 'aiwg: exit 1' : 'aiwg: Grok MCP doctor reported unhealthy',
    ]);
    expect(mocks.spawnSync).toHaveBeenCalledWith('fake-grok', ['mcp', 'doctor', 'aiwg', '--json'], expect.any(Object));
  });

  it.each([
    ['captured payload', async () => JSON.parse(await readFile('test/fixtures/providers/grok-build/captured-20261124/mcp-doctor.json', 'utf8')),
      ['aiwg: Grok MCP doctor reported unhealthy; folder untrusted: repo-local (project-scoped) server not started for an untrusted folder']],
    ['failing count only', async () => ({ servers: [], failing_count: 1 }), ['aiwg: Grok MCP doctor reported unhealthy']],
    ['healthy servers', async () => ({ servers: [{ name: 'aiwg', healthy: true, checks: [] }], healthy_count: 1, failing_count: 0 }), []],
  ])('reads the native exit-0 doctor shape: %s', async (_name, payload, diagnostics) => {
    const root = await mkdtemp(join(tmpdir(), 'aiwg-grok-doctor-'));
    roots.push(root);
    const configPath = join(root, 'config.toml');
    await writeFile(configPath, '# >>> AIWG-managed Grok MCP: aiwg\n[mcp_servers.aiwg]\ncommand="aiwg"\n');
    const doctor = JSON.stringify(await payload());
    mocks.spawnSync.mockImplementation((_binary, args: string[]) => ({
      status: 0, stderr: '', stdout: args[1] === 'doctor' ? doctor : JSON.stringify({ mcpServers: [{ name: 'aiwg' }] }),
    }));
    const result = await inspectGrokBuildNative({ projectDir: root, configPath, binary: 'fake-grok' });
    expect(result).toMatchObject({ mcp: diagnostics.length ? 'unhealthy' : 'configured', diagnostics });
  });
});
