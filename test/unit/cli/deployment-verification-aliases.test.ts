// Legacy installed names must resolve at either registry scope during verification.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { emptyConfig, writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import { REGISTRY_ID_TO_USE_NAME } from '../../../src/config/framework-aliases.js';
import { verifyProviderDeployment } from '../../../src/cli/services/deployment-verification.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'aiwg-verify-alias-'));
  vi.stubEnv('AIWG_USER_REGISTRY_PATH', path.join(root, 'installed.json'));
  vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
  await mkdir(path.join(root, 'framework'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it.each(Object.entries(REGISTRY_ID_TO_USE_NAME))('verifies legacy %s records requested as %s at both scopes', async (id, name) => {
  const config = emptyConfig(['claude']);
  const entry = { deployedTo: { claude: { agents: 0, commands: 0, skills: 0, rules: 0 } } };
  config.installed[id] = entry;
  await writeAiwgConfig(root, config);
  await writeFile(path.join(root, 'installed.json'), JSON.stringify({ version: '1', installed: { [id]: entry } }));
  for (const scope of ['project', 'user'] as const) {
    const result = await verifyProviderDeployment({ projectRoot: root, frameworkRoot: path.join(root, 'framework'),
      provider: 'claude', scope, requestedBundles: [name], contextOptOut: true });
    expect(result.findings.filter(item => item.id.startsWith('registry-')), scope).toEqual([]);
  }
});

it('still rejects a matching alias with no deployment for the requested provider', async () => {
  const config = emptyConfig(['claude']);
  config.installed['cicd-complete'] = { deployedTo: { codex: {} } };
  await writeAiwgConfig(root, config);
  const result = await verifyProviderDeployment({ projectRoot: root, frameworkRoot: path.join(root, 'framework'),
    provider: 'claude', scope: 'project', requestedBundles: ['cicd'], contextOptOut: true });
  expect(result.findings).toContainEqual(expect.objectContaining({ id: 'registry-missing:cicd', severity: 'blocking' }));
});
