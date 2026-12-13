// Build quickrefs from validated bundles while retaining rejected sibling diagnostics.
import { discoverProjectLocalBundles } from './project-local-discovery.js';

export async function discoverProjectQuickrefBundles(projectDir: string) {
  const discovery = await discoverProjectLocalBundles(projectDir);
  if (!discovery.errors.length) return { ...discovery, warnings: [] as string[] };
  // Loaded on demand: during an update, releases before 2026.11.7 load this file
  // from the new package while still holding a manifest.js without this export.
  const { formatManifestValidationError: format } = await import('./manifest.js');
  return {
    ...discovery,
    warnings: discovery.errors.map(error =>
      `${error.path}: ${format ? format(error) : error.field}`),
  };
}
