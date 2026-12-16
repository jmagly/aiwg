#!/usr/bin/env node
// Unshipped launcher: temporary account authority, then the unchanged CLI/fixture entry.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installHostRegistryUnitAccount } from './host-registry-account.mjs';
import { withAccountContext } from '../../src/effects/host-registry/account-context.mjs';

const [file, ...args] = process.argv.slice(2);
if (!file) throw new Error('Usage: aiwg-cli-test-account.mjs <account.json> [--entry script] <CLI args>');
const fixture = JSON.parse(readFileSync(file, 'utf8'));
installHostRegistryUnitAccount(fixture.home, undefined, { allowTmpfs: true });
const { runtime } = await import('../../dist/src/effects/host-registry/runtime.mjs');
installHostRegistryUnitAccount(fixture.home, runtime, { allowTmpfs: true });
const context = { home: fixture.home, uid: fixture.uid, platformPaths: fixture.platformPaths, allowTmpfs: true };
const facade = new URL('./cli-test-signing.mjs', import.meta.url).href;
const subprocessFacade = new URL('./cli-test-subprocess.mjs', import.meta.url).href;
registerHooks({ resolve(specifier, info, next) {
  const result = next(specifier, info);
  if (result.url.includes('account-original')) return result;
  if (!fixture.registrySelection && /\/dist\/src\/effects\/host\.js$/.test(result.url)) return { url: facade, shortCircuit: true };
  if (!fixture.registrySelection && /\/src\/effects\/host\.(?:js|ts)$/.test(result.url)) return { url: new URL('./cli-test-signing-source.mjs', import.meta.url).href, shortCircuit: true };
  if (/\/(?:dist\/)?src\/process\/bounded-child-process\.mjs$/.test(result.url)) return { url: subprocessFacade, shortCircuit: true };
  return result;
} });
const { initializeTestSigning } = await import(facade);
initializeTestSigning(fixture.seed);
const { initializeTestSubprocess } = await import(subprocessFacade);
initializeTestSubprocess(resolve(file));
const entry = args[0] === '--entry' ? resolve(args.splice(0, 2)[1])
  : fileURLToPath(new URL('../../bin/aiwg.mjs', import.meta.url));
// Entry-point guards and argv parsing see exactly the same script/arguments as a direct launch.
process.argv = [process.execPath, entry, ...args];
await withAccountContext(context, async () => {
  const { withAccountContext: withBuiltContext } = await import('../../dist/src/effects/host-registry/account-context.mjs');
  await withBuiltContext(context, () => import(pathToFileURL(entry).href));
});
