import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { claudeDesktopConfigPath } from '../../../src/mcp/claude-install.mjs';
import { claudeDesktopCollisions } from '../../../src/mcp/claude-collisions.mjs';
import { McpServerRegistry, injectServers } from '../../../src/mcp/registry.js';
import * as runtimeRegistry from '../../../src/mcp/registry.mjs';
import { main } from '../../../src/mcp/cli.mjs';

let root: string;
let desktop: string;
let project: string;
let config: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aiwg-collisions-'));
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  vi.stubEnv('APPDATA', join(root, 'roaming'));
  vi.stubEnv('AIWG_CONFIG', join(root, 'config'));
  desktop = claudeDesktopConfigPath();
  project = join(root, 'project');
  config = join(project, '.mcp.json');
  await mkdir(project);
  await mkdir(dirname(desktop), { recursive: true });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe('Claude Desktop precedence', () => {
  it('checks names without disclosing definitions and skips unrelated destinations', async () => {
    await writeFile(desktop, JSON.stringify({ mcpServers: { aiwg: { command: 'private-command' }, other: {} } }));
    const warnings = await claudeDesktopCollisions('claude-code', undefined, ['aiwg', 'absent'], config);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('shadows');
    expect(warnings[0]).toContain(config);
    expect(warnings[0]).toContain(desktop);
    expect(warnings[0]).not.toContain('private-command');
    for (const [provider, scope, names] of [['cursor', 'project', ['aiwg']], ['claude', 'user', ['aiwg']], ['claude', 'project', []]] as const) {
      expect(await claudeDesktopCollisions(provider, scope, [...names], config)).toEqual([]);
    }
  });

  it.each(['{', 'null', '[]', '{"mcpServers":[]}', '{"mcpServers":null}'])(
    'reports an unchecked Desktop file for %s without writing it', async content => {
      await writeFile(desktop, content);
      expect((await claudeDesktopCollisions('claude', 'project', ['aiwg'], config))[0]).toContain('Cannot check');
      expect(await readFile(desktop, 'utf8')).toBe(content);
    },
  );

  it('handles missing and noncolliding server maps', async () => {
    expect(await claudeDesktopCollisions('claude', 'project', ['aiwg'], config)).toEqual([]);
    for (const content of ['{}', '{"mcpServers":{"other":{}}}']) {
      await writeFile(desktop, content);
      expect(await claudeDesktopCollisions('claude', 'project', ['aiwg'], config)).toEqual([]);
    }
  });

  it.each([true, false])('reports both registry injection collisions (dryRun=%s)', async dryRun => {
    const content = JSON.stringify({ mcpServers: { aiwg: { command: 'desktop-server' } } });
    await writeFile(desktop, content);
    for (const api of [{ McpServerRegistry, injectServers }, runtimeRegistry]) {
      const registry = new api.McpServerRegistry(join(root, 'config/mcp-servers.json'));
      if (!(await registry.get('aiwg'))) await registry.add({ name: 'aiwg', type: 'stdio', command: 'aiwg', args: ['mcp', 'serve'] });
      const result = await api.injectServers(registry, 'claude-code', { projectDir: project, dryRun });
      expect(result.warnings?.[0]).toContain('shadows');
    }
    expect(await readFile(desktop, 'utf8')).toBe(content);
    if (dryRun) await expect(readFile(config)).rejects.toMatchObject({ code: 'ENOENT' });
    else expect(JSON.parse(await readFile(config, 'utf8')).mcpServers.aiwg.command).toBe('aiwg');
  });

  it.each(['claude-code', 'claude-desktop'])('explains when to start a session after %s install', async target => {
    await writeFile(desktop, JSON.stringify({ mcpServers: { aiwg: {} } }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await main(['install', target, '--project', project]);
    expect(log.mock.calls.flat().join('\n')).toContain(target === 'claude-code' ? 'no Desktop restart required' : 'Restart claude-desktop');
    expect(warn.mock.calls.flat().join('\n').includes('shadows')).toBe(target === 'claude-code');
    if (target === 'claude-code') {
      warn.mockClear();
      await main(['install', target, '--project', project, '--dry-run']);
      expect(warn.mock.calls.flat().join('\n')).toContain('shadows');
    }
  });

  it('preserves registry administration and locator policy through a colliding install', async () => {
    await writeFile(desktop, JSON.stringify({ mcpServers: { aiwg: {} } }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await main(['credential-policy', 'references']);
    await main(['add', 'aiwg', '--type', 'stdio', '--command', 'aiwg']);
    await main(['install', 'claude-code', '--project', project]);
    expect(warn.mock.calls.flat().join('\n')).toContain('shadows');
    for (const command of ['list', 'ls']) {
      log.mockClear();
      await main([command]);
      expect(log.mock.calls.flat().join('\n')).toContain('aiwg');
    }
    await main(['update', 'aiwg', '--description', 'Local discovery server']);
    await main(['inject', '--provider', 'claude-code', '--project', project]);
    await main(['profile', 'list']);
    await main(['info']);
    await main(['remove', 'aiwg']);
    await main(['add', 'aiwg', '--type', 'stdio', '--command', 'aiwg']);
    await main(['rm', 'aiwg']);
    const registry = new runtimeRegistry.McpServerRegistry();
    expect(await registry.list()).toEqual([]);
    expect(await registry.getCredentialPolicy()).toBe('references');
    expect(JSON.parse(await readFile(config, 'utf8')).mcpServers.aiwg.command).toBe('aiwg');
    await expect(main(['uninject', '--provider', 'claude-code'])).rejects.toThrow('uninject supports');
    for (const command of ['--help', '-h', 'help']) {
      log.mockClear();
      await main([command]);
      expect(log.mock.calls.flat().join('\n')).toContain('claude-desktop');
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit refused'); });
    await expect(main(['unknown-command'])).rejects.toThrow('exit refused');
    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith('Unknown command: unknown-command');
  });

  it.each([
    ['install', 'claude-code'], ['install', 'claude'],
    ['inject', '--provider', 'claude-code'], ['inject', '--provider', 'claude'],
  ])('reports runtime %s %s collisions in normal and dry runs', (...args) => {
    return (async () => {
      await writeFile(desktop, JSON.stringify({ mcpServers: { aiwg: {} } }));
      await mkdir(join(root, 'config'), { recursive: true });
      await writeFile(join(root, 'config/mcp-servers.json'), JSON.stringify({
        apiVersion: 'aiwg.io/v1', kind: 'McpServerRegistry',
        servers: { aiwg: { name: 'aiwg', type: 'stdio', command: 'aiwg' } },
      }));
      for (const dry of [true, false]) {
        const result = spawnSync(process.execPath, [resolve('src/mcp/cli.mjs'), ...args, ...(dry ? ['--dry-run'] : [])], {
          cwd: project, env: { ...childTempEnv(), PATH: process.env.PATH, HOME: root, APPDATA: join(root, 'roaming'),
            AIWG_CONFIG: join(root, 'config'), CLAUDECODE: '1' }, encoding: 'utf8', timeout: 30_000,
        });
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).toContain('shadows');
      }
    })();
  });
});
