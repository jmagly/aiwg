// Explicit disposable-account product lane; no synthetic HOME/account adapter is installed.
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { keySourcesLiveFiles } from './test-lanes.mjs';
export default defineConfig({
  root: fileURLToPath(new URL('../', import.meta.url)),
  test: {
    include: keySourcesLiveFiles,
    environment: 'node', pool: 'forks', maxWorkers: 1, fileParallelism: false,
    testTimeout: 60_000, hookTimeout: 30_000, restoreMocks: true,
  },
});
