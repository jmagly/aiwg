import * as fs from 'fs/promises';
import * as path from 'path';
import type { Registry, RegistryEntry } from '../../../../src/plugin/registry-validator.js';

export function registryFixture(testDir: string) {
  /**
   * Helper to create a registry file
   */
  async function createRegistry(plugins: RegistryEntry[] = []): Promise<void> {
    const registry: Registry = {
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
  async function createPluginDir(pluginPath: string, withManifest: boolean = true): Promise<void> {
    const fullPath = path.join(testDir, pluginPath);
    await fs.mkdir(fullPath, { recursive: true });

    if (withManifest) {
      await fs.writeFile(
        path.join(fullPath, 'manifest.json'),
        JSON.stringify({ name: path.basename(pluginPath), version: '1.0.0' })
      );
    }
  }

  return { createRegistry, createPluginDir };
}
