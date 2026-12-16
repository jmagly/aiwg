// Explicit in-process account/store adapters for copied fake installations, never a shipped runtime override.
import { copyFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
export async function installTemporarySigningFacade(installed, root, repo, registeredSelection = false) {
  const host = path.join(installed, 'dist/src/effects/host.js');
  await copyFile(host, path.join(installed, 'dist/src/effects/host-fixture-original.js'));
  const accountHome = path.join(root, 'signing-fixture-account');
  await mkdir(accountHome, { recursive: true, mode: 0o700 });
  const helper = pathToFileURL(path.join(repo, 'test/helpers/host-registry-account.mjs')).href;
  await writeFile(host, `// Temporary test installation: explicit account and synthetic file store.
export * from './host-fixture-original.js';
import { effectSession as original } from './host-fixture-original.js';
import { FileSecretStore } from '../auth/credential-store.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionWorkerFixtureKey } from ${JSON.stringify(pathToFileURL(path.join(repo, 'test/helpers/worker-fixture-key.mjs')).href)};
import { enrollSyntheticInstalledSession } from ${JSON.stringify(pathToFileURL(path.join(repo, 'test/helpers/registered-signing-fixture.mjs')).href)};
import { runtime } from './host-registry/runtime.mjs';
import { installHostRegistryUnitAccount } from ${JSON.stringify(helper)};
installHostRegistryUnitAccount(${JSON.stringify(accountHome)}, runtime, { allowTmpfs: true });
export async function effectSession(project, subsystem, deps = {}) {
  const session = await original(project, subsystem, deps);
  const fixtureKey = session.config.keyProvider?.path ?? (project.startsWith(${JSON.stringify(root + path.sep)}) && session.scope.project.startsWith('worker-tree-')
    ? await provisionWorkerFixtureKey(${JSON.stringify(accountHome)}, project) : undefined);
  if (typeof fixtureKey !== 'string' || !fixtureKey.startsWith(${JSON.stringify(path.dirname(root) + path.sep)}) || !fixtureKey.endsWith('/synthetic-ledger-key')) throw new Error('Temporary synthetic fixture key required');
  if (${registeredSelection}) {
    await enrollSyntheticInstalledSession(session, ${JSON.stringify(installed)}, fixtureKey); return session;
  }
  session.deps = { keyStore: () => new FileSecretStore(fixtureKey, true), ...deps };
  return session;
}
`);
}
