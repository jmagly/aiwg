// Deploy the shared prompt discovery hook for Muse's additionalContext contract.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { importImpl } from '../../_resolve-impl.mjs';

export const { promptDiscoveryHook, managedMuseHooks } = await importImpl(import.meta.url, 'extensions/muse-managed-hooks.js');

const { authorizeSynchronousHookInstallation } = await importImpl(import.meta.url, 'cli/hook-installation-sync.js');

export function deployPromptDiscovery(targetDir, options = {}) {
  const directory = path.join(targetDir, '.muse', 'hooks');
  if (fs.existsSync(directory) && fs.lstatSync(directory).isSymbolicLink()) {
    throw new Error('Refusing to deploy prompt discovery through a symlinked .muse/hooks directory.');
  }
  const source = fileURLToPath(new URL('../../../agentic/code/addons/aiwg-hooks/hooks/aiwg-prompt-discovery.cjs', import.meta.url));
  authorizeSynchronousHookInstallation(targetDir, 'muse-prompt-discovery', [{ file: path.join(directory, 'aiwg-prompt-discovery.cjs'), content: fs.readFileSync(source) }], options);
  if (options.dryRun) return;
  fs.mkdirSync(directory, { recursive: true });
  fs.copyFileSync(fileURLToPath(new URL('../../../agentic/code/addons/aiwg-hooks/hooks/aiwg-prompt-discovery.cjs', import.meta.url)),
    path.join(directory, 'aiwg-prompt-discovery.cjs'));
}

export function museHooksForTarget(targetDir, scope) {
  return managedMuseHooks(targetDir, fs.readFileSync(fileURLToPath(new URL('../../../agentic/code/addons/aiwg-hooks/hooks/aiwg-prompt-discovery.cjs', import.meta.url))), scope);
}
