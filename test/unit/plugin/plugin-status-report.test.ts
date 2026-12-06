/**
 * Tests for PluginStatus
 *
 * @module test/unit/plugin/plugin-status.test
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import {
  PluginStatus,
  PluginEntry
} from '../../../src/plugin/plugin-status.js';

describe('PluginStatus reports', () => {
  let testDir: string;
  let pluginStatus: PluginStatus;

  beforeEach(async () => {
    // Create temp directory for tests
    testDir = path.join(os.tmpdir(), `plugin-status-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await fs.mkdir(testDir, { recursive: true });

    pluginStatus = new PluginStatus(testDir);
  });

  afterEach(async () => {
    // Clean up temp directory
    await fs.rm(testDir, { recursive: true, force: true });
  });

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

  describe('generateReport', () => {
    it('should generate text report', async () => {
      const plugin: PluginEntry = {
        id: 'test-framework',
        type: 'framework',
        name: 'Test Framework',
        version: '1.0.0',
        path: 'frameworks/test-framework',
        installedAt: new Date().toISOString()
      };

      await createRegistry([plugin]);
      await createPluginDir('frameworks/test-framework', { withManifest: true, withProjects: true });

      const report = await pluginStatus.generateReport();

      expect(report).toContain('AIWG - Plugin Status');
      expect(report).toContain('Summary:');
      expect(report).toContain('FRAMEWORKS');
      expect(report).toContain('test-framework');
    });

    it('should filter report by type', async () => {
      const framework: PluginEntry = {
        id: 'fw',
        type: 'framework',
        name: 'Framework',
        version: '1.0.0',
        path: 'frameworks/fw',
        installedAt: new Date().toISOString()
      };

      const addon: PluginEntry = {
        id: 'addon',
        type: 'add-on',
        name: 'Add-on',
        version: '1.0.0',
        path: 'add-ons/addon',
        installedAt: new Date().toISOString(),
        parentFramework: 'fw'
      };

      await createRegistry([framework, addon]);
      await createPluginDir('frameworks/fw');
      await createPluginDir('add-ons/addon');

      const report = await pluginStatus.generateReport({ type: 'framework' });

      expect(report).toContain('fw');
      expect(report).not.toContain('ADD-ONS');
    });

    it('should show health issues in verbose mode', async () => {
      const plugin: PluginEntry = {
        id: 'broken',
        type: 'framework',
        name: 'Broken',
        version: '1.0.0',
        path: 'frameworks/broken',
        installedAt: new Date().toISOString()
      };

      await createRegistry([plugin]);
      // Don't create directory - will cause error

      const report = await pluginStatus.generateReport({ verbose: true });

      expect(report).toContain('Issues:');
      expect(report).toContain('Plugin directory not found');
    });
  });

  describe('Verbose Mode', () => {
    it('should include disk usage in verbose mode', async () => {
      const plugin: PluginEntry = {
        id: 'test-plugin',
        type: 'framework',
        name: 'Test Plugin',
        version: '1.0.0',
        path: 'frameworks/test-plugin',
        installedAt: new Date().toISOString()
      };

      await createRegistry([plugin]);
      await createPluginDir('frameworks/test-plugin', { withManifest: true, withProjects: true });

      // Create a file with some content
      await fs.writeFile(
        path.join(testDir, 'frameworks/test-plugin/test.txt'),
        'Some test content that takes up space'
      );

      await fs.mkdir(path.join(testDir, 'frameworks/test-plugin/nested'));
      await fs.writeFile(path.join(testDir, 'frameworks/test-plugin/nested/data.bin'), Buffer.from([0, 255, 128]));
      const result = await pluginStatus.getStatus({ verbose: true });

      expect(result[0].diskUsage).toBeDefined();
      expect(result[0].diskUsage).toBeGreaterThan(0);
      expect(result[0].diskUsage).toBe(
        Buffer.byteLength(JSON.stringify({ name: 'test-plugin', version: '1.0.0' }))
        + Buffer.byteLength('Some test content that takes up space') + 3
      );
    });

    it('should not include disk usage when not verbose', async () => {
      const plugin: PluginEntry = {
        id: 'test-plugin',
        type: 'framework',
        name: 'Test Plugin',
        version: '1.0.0',
        path: 'frameworks/test-plugin',
        installedAt: new Date().toISOString()
      };

      await createRegistry([plugin]);
      await createPluginDir('frameworks/test-plugin');

      const result = await pluginStatus.getStatus({ verbose: false });

      expect(result[0].diskUsage).toBeUndefined();
    });
  });
});
