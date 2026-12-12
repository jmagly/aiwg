import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Signed-role, administrative-grant and proof-bundle UAT with real vendor CLIs (#4936).
 * Calls real models, so charges apply. Never in CI. Run on demand:
 *   npm run uat:authorization-live
 *   AIWG_UAT_PROVIDERS=codex npm run uat:authorization-live
 */
export default defineConfig({
  root: path.resolve(import.meta.dirname, '..'),
  test: {
    include: ['test/uat/authorization-providers-live.uat.ts'],
    setupFiles: ['./test/helpers/default-home-isolation.mjs'],
    environment: 'node',
    globals: false,
    testTimeout: 420_000,
    hookTimeout: 30_000,
    reporters: ['verbose'],
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
  },
});
