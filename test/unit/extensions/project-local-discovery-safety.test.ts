/** Filesystem safety controls for project-local bundle discovery. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync, symlinkSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { discoverProjectLocalBundles } from '../../../src/extensions/project-local-discovery.js';
import { PROJECT_LOCAL_SEARCH_PATHS_ENV } from '../../../src/extensions/project-local-paths.js';
import { writeBundle, writeBundleAtRoot, validManifest } from '../../helpers/project-local-discovery-fixtures.js';

const ARTIFACT_ENV_KEYS = [
  'AIWG_ARTIFACTS_PATH',
  'AIWG_PROJECT_ARTIFACTS_PATH',
  'AIWG_PROJECT_AIWG_DIR',
  PROJECT_LOCAL_SEARCH_PATHS_ENV,
] as const;

let originalEnv: Partial<Record<typeof ARTIFACT_ENV_KEYS[number], string | undefined>> = {};

function makeTmpDir(): string {
  const dir = join(tmpdir(), `aiwg-pl-discovery-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe('project-local-discovery filesystem safety', () => {
  let tmpDir: string;

  beforeEach(() => {
    originalEnv = {};
    for (const key of ARTIFACT_ENV_KEYS) {
      originalEnv[key] = process.env[key];
      delete process.env[key];
    }
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    for (const key of ARTIFACT_ENV_KEYS) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('NFR-PL-10: symlink refusal', () => {
    it('refuses symlinked bundle directory by default', async () => {
      // Create a real bundle outside .aiwg
      const realBundle = join(tmpDir, 'real-bundle');
      mkdirSync(realBundle);
      writeFileSync(join(realBundle, 'manifest.json'), JSON.stringify(validManifest({ id: 'real' })));

      // Create a symlink at .aiwg/addons/foo pointing to real-bundle
      mkdirSync(join(tmpDir, '.aiwg', 'addons'), { recursive: true });
      symlinkSync(realBundle, join(tmpDir, '.aiwg', 'addons', 'foo'));

      const result = await discoverProjectLocalBundles(tmpDir);
      expect(result.bundles).toHaveLength(0);
      expect(result.errors.some((e) => e.actual === 'symlink')).toBe(true);
    });

    it('accepts symlinked bundle directory when allowSymlinks is true', async () => {
      const realBundle = join(tmpDir, 'real-bundle');
      mkdirSync(realBundle);
      writeFileSync(join(realBundle, 'manifest.json'), JSON.stringify(validManifest({ id: 'real' })));

      mkdirSync(join(tmpDir, '.aiwg', 'addons'), { recursive: true });
      symlinkSync(realBundle, join(tmpDir, '.aiwg', 'addons', 'foo'));

      const result = await discoverProjectLocalBundles(tmpDir, { allowSymlinks: true });
      expect(result.bundles).toHaveLength(1);
      expect(result.bundles[0].id).toBe('real');
    });
  });

  describe('NFR-PL-6: case-conflict refusal', () => {
    it('refuses two bundles within the same type that differ only in case', async () => {
      writeBundle(tmpDir, 'addons', 'foo', validManifest({ id: 'foo' }));
      // Uppercase manifest IDs are invalid before collision detection. Both
      // directories need valid, colliding IDs to exercise that guard.
      writeBundle(tmpDir, 'addons', 'Foo', validManifest({ id: 'foo' }));
      if (readdirSync(join(tmpDir, '.aiwg', 'addons')).length === 1) {
        // Keep two valid bundles on case-insensitive filesystems too.
        const extraRoot = join(tmpDir, 'extra-bundles');
        process.env[PROJECT_LOCAL_SEARCH_PATHS_ENV] = extraRoot;
        writeBundleAtRoot(extraRoot, 'addons', 'foo', validManifest({ id: 'foo' }));
      }
      const result = await discoverProjectLocalBundles(tmpDir);
      expect(result.bundles).toEqual([]);
      expect(result.counts.addon).toBe(0);
      expect(result.isEmpty).toBe(false);
      expect(result.errors.filter(error => error.field === 'id')).toHaveLength(2);
      expect(result.errors.every(error => error.actual.includes('collides with'))).toBe(true);
    });
  });

});
