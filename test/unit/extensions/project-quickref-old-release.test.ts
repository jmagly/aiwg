/** Releases before 2026.11.7 load this file from a newer package beside their own cached manifest.js. */
import { afterEach, expect, it, vi } from 'vitest';

const errors = [{ path: '.aiwg/addons/broken/manifest.json', field: 'type', expected: 'addon', actual: 'missing', severity: 'error' }];
const load = async (found: unknown[], manifest: Record<string, unknown>) => {
  vi.resetModules();
  vi.doMock('../../../src/extensions/project-local-discovery.js', () => ({
    discoverProjectLocalBundles: async () => ({ bundles: [], errors: found }) }));
  vi.doMock('../../../src/extensions/manifest.js', () => manifest);
  return (await import('../../../src/extensions/project-quickref-discovery.js')).discoverProjectQuickrefBundles('/project');
};
afterEach(() => { vi.doUnmock('../../../src/extensions/project-local-discovery.js'); vi.doUnmock('../../../src/extensions/manifest.js'); vi.resetModules(); });

it('does not need the manifest formatter when every bundle is valid', async () => {
  await expect(load([], { formatManifestValidationError: undefined })).resolves.toMatchObject({ warnings: [] });
});
it('names the broken bundle with or without the formatter', async () => {
  await expect(load(errors, { formatManifestValidationError: undefined })).resolves.toMatchObject({
    warnings: ['.aiwg/addons/broken/manifest.json: type'] });
  await expect(load(errors, { formatManifestValidationError: () => 'formatted' })).resolves.toMatchObject({
    warnings: ['.aiwg/addons/broken/manifest.json: formatted'] });
});
it('has no static manifest import', async () => {
  const { readFile } = await import('node:fs/promises');
  expect(await readFile('src/extensions/project-quickref-discovery.ts', 'utf8')).not.toMatch(/^import .*manifest\.js/m);
});
