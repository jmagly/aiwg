import base from './vitest.config.js';
import { hostIsolationFiles } from './test-lanes.mjs';

// Real empty-root account tests require a namespace-enabled host, never container CI.
export default {
  ...base,
  test: {
    ...base.test,
    include: hostIsolationFiles,
    exclude: ['node_modules/**', 'dist/**'],
    globalSetup: ['./test/helpers/host-isolation-setup.mjs'],
    pool: 'forks', maxWorkers: 1, minWorkers: 1, fileParallelism: false,
  },
};
