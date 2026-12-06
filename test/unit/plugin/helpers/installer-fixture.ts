import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PluginInstaller, type PluginManifest } from '../../../../src/plugin/plugin-installer.js';

export async function createInstallerFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-installer-test-'));
  const testDir = path.join(root, 'installed');
  const pluginDir = path.join(root, 'source');
  await fs.mkdir(testDir);
  await fs.mkdir(pluginDir);
  const installer = new PluginInstaller(testDir);

  async function createTestPlugin(manifest: Partial<PluginManifest>): Promise<string> {
    const fullManifest: PluginManifest = {
      id: 'test-plugin', type: 'framework', name: 'Test Plugin',
      version: '1.0.0', description: 'A test plugin', ...manifest
    };
    await fs.writeFile(path.join(pluginDir, 'manifest.json'), JSON.stringify(fullManifest, null, 2));
    await fs.writeFile(path.join(pluginDir, 'README.md'), '# Test Plugin');
    await fs.mkdir(path.join(pluginDir, 'agents'), { recursive: true });
    await fs.writeFile(path.join(pluginDir, 'agents', 'test-agent.md'), '# Test Agent');
    return pluginDir;
  }

  return {
    testDir, pluginDir, installer, createTestPlugin,
    cleanup: () => fs.rm(root, { recursive: true, force: true })
  };
}
