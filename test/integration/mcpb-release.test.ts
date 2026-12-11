import { childTempEnv } from '../helpers/child-temp-env.mjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
// @ts-expect-error release tooling is native ESM
import { buildMcpb, validateManifest } from '../../tools/release/build-mcpb.mjs';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aiwg-mcpb-test-'));
  vi.stubEnv('HOME', root);
  vi.stubEnv('AIWG_CONFIG', join(root, 'config'));
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe('offline MCPB release discovery gate', () => {
  it('builds a deterministic archive with only reviewed files and locator configuration', async () => {
    const { output, manifest } = await buildMcpb({ outputDir: root });
    const first = await readFile(output);
    await buildMcpb({ outputDir: root });
    expect(await readFile(output)).toEqual(first);
    const inventory = JSON.parse(execFileSync('python3', ['-c',
      'import zipfile,json,sys; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({n:z.read(n).decode() for n in z.namelist()}))', output,
    ], { encoding: 'utf8', timeout: 30_000 }));
    expect(Object.keys(inventory).sort()).toEqual(['LICENSE', 'README.md', 'manifest.json', 'server/index.mjs']);
    expect(JSON.parse(inventory['manifest.json'])).toEqual(manifest);
    expect(manifest.version).toBe(JSON.parse(await readFile('package.json', 'utf8')).version);
    expect(manifest.compatibility.platforms).toEqual(['darwin', 'win32', 'linux']);
    expect(manifest.server.entry_point).toBe('server/index.mjs');
    expect(Object.keys(manifest.user_config)).toEqual(['AIWG_ROOT']);
    for (const change of [
      { user_config: { ...manifest.user_config, SERVICE_LOCATOR: { type: 'string' } } },
      { server: { ...manifest.server, mcp_config: { env: { AIWG_ROOT: '/unexpected' } } } },
    ]) expect(() => validateManifest({ ...manifest, ...change })).toThrow();
  });

  it('starts the installed server through the extracted launcher over stdio', async () => {
    const { output } = await buildMcpb({ outputDir: root });
    execFileSync('python3', ['-c', 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', output, join(root, 'unpacked')], { timeout: 30_000 });
    const entry = join(root, 'unpacked/server/index.mjs');
    const transport = new StdioClientTransport({ command: process.execPath, args: [entry],
      cwd: root, stderr: 'pipe', env: { ...childTempEnv(), PATH: process.env.PATH || '', HOME: root,
        AIWG_CONFIG: join(root, 'config'), AIWG_ROOT: resolve('.'), AIWG_UPDATE_CHECK: 'false' } });
    const client = new Client({ name: 'mcpb-offline-check', version: '1.0.0' });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools.some(tool => tool.name === 'discover')).toBe(true);
      expect(tools.tools.some(tool => tool.name === 'artifact-write')).toBe(true);
    } finally { await client.close(); }
    const invalid = spawnSync(process.execPath, [entry], {
      cwd: root, env: { ...childTempEnv(), HOME: root, AIWG_CONFIG: join(root, 'config'), AIWG_ROOT: 'relative' },
      encoding: 'utf8', timeout: 30_000,
    });
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('Unable to start');
    expect(invalid.stdout).toBe('');
  });

  it('keeps the enterprise recipe restricted to locators and names its unverified policy step', async () => {
    const docs = await readFile('docs/mcp/README.md', 'utf8');
    const section = docs.split('### Enterprise managedMcpServers recipe')[1].split('### Cursor')[0];
    const config = JSON.parse(section.split('```json\n')[1].split('```')[0]);
    expect(config.managedMcpServers.aiwg.env).toEqual({
      AIWG_AUTH_LOCATOR_ENV: 'AIWG_SERVICE_VAULT_PATH', AIWG_AUTH_ROLE_LOCATOR: 'auth/approle/role/aiwg-desktop',
    });
    expect(section).toContain('toolPolicy');
    expect(section).toContain('default deny');
    expect(section).toContain('secret_id_num_uses');
    expect(section).toContain('policy_mode: exact');
    expect(section).toContain('schema shipped with your Desktop version');
  });
});
