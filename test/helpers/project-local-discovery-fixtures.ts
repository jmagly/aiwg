import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

export function writeBundle(
  projectDir: string,
  type: 'extensions' | 'addons' | 'frameworks' | 'plugins' | 'providers',
  name: string,
  manifest: Record<string, unknown>
): void {
  writeBundleAtRoot(join(projectDir, '.aiwg'), type, name, manifest);
}

export function writeBundleAtRoot(
  rootDir: string,
  type: 'extensions' | 'addons' | 'frameworks' | 'plugins' | 'providers',
  name: string,
  manifest: Record<string, unknown>
): void {
  const bundleDir = join(rootDir, type, name);
  mkdirSync(bundleDir, { recursive: true });
  writeFileSync(join(bundleDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

export function validManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'foo',
    type: 'addon',
    name: 'Foo',
    version: '1.0.0',
    description: 'Test addon',
    manifestVersion: '1',
    platforms: { claude: 'full' },
    keywords: ['test'],
    deployment: { pathTemplate: '.{platform}/skills/{id}.md' },
    addonConfig: { entry: { skills: 'skills/' } },
    ...overrides,
  };
}

