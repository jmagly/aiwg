// Give each test file private user state before its modules or hooks run.
import { afterAll, inject, vi } from 'vitest';
import { installHostRegistryUnitAccount } from './host-registry-account.mjs';
import { createTemporaryHome } from './temporary-home.mjs';

// Nest under the run-owned fallback so global teardown also cleans homes left
// by a failed worker. Immutable corpus caches remain outside this private HOME.
const laneHome = inject('defaultLaneHome');
// Packaging and artifact-index lanes own their independent HOME policies.
if (laneHome) {
  const { env, cleanup } = createTemporaryHome('file-', laneHome);
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  delete env.CODEX_HOME;
  Object.assign(process.env, env);
  // A set CODEX_HOME is a provider-detection signal; keep the fallback behavior.
  delete process.env.CODEX_HOME;

  const restoreRegistryAccount = installHostRegistryUnitAccount(env.HOME, undefined, { allowTmpfs: true });
  // Module-reset tests must keep the explicit account adapter instead of falling back to the real OS account.
  const { runtime: isolatedRegistryRuntime } = await import('../../src/effects/host-registry/runtime.mjs');
  vi.doMock('../../src/effects/host-registry/runtime.mjs', () => ({ runtime: isolatedRegistryRuntime }));
  // Qualification tools resolve the built module; give that separate ESM instance the same unit OS seam.
  let restoreBuiltRegistryAccount = () => {};
  try {
    const { runtime } = await import('../../dist/src/effects/host-registry/runtime.mjs');
    restoreBuiltRegistryAccount = installHostRegistryUnitAccount(env.HOME, runtime, { allowTmpfs: true });
  } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }

  // Preserve the explicit runtime seam while letting each file install its own
  // child-process mocks before product helpers are evaluated.
  vi.resetModules();

  afterAll(() => {
    restoreRegistryAccount();
    restoreBuiltRegistryAccount();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    cleanup();
  });
}
