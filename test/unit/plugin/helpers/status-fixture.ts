import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { PluginEntry } from '../../../../src/plugin/plugin-status.js';

export function createStatusFixture(testDir: string) {
  /**
   * Helper to create a registry file
   */
  async function createRegistry(plugins: PluginEntry[] = []): Promise<void> {
    const registry = {
      version: '1.0.0',
      lastModified: new Date().toISOString(),
      plugins
    };
    await fs.writeFile(
      path.join(testDir, 'registry.json'),
      JSON.stringify(registry, null, 2)
    );
  }

  /**
   * Helper to create a plugin directory
   */
  async function createPluginDir(pluginPath: string, options: { withManifest?: boolean; withProjects?: boolean } = {}): Promise<void> {
    const fullPath = path.join(testDir, pluginPath);
    await fs.mkdir(fullPath, { recursive: true });

    if (options.withManifest !== false) {
      await fs.writeFile(
        path.join(fullPath, 'manifest.json'),
        JSON.stringify({ name: path.basename(pluginPath), version: '1.0.0' })
      );
    }

    if (options.withProjects) {
      await fs.mkdir(path.join(fullPath, 'projects'), { recursive: true });
    }
  }

  return { createRegistry, createPluginDir };
}
