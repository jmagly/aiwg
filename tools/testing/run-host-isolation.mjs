#!/usr/bin/env node
// Fail before discovery when the host cannot enforce the account sandbox.
import { boundedSpawnSync } from '../../src/process/bounded-child-process.mjs';
import { fileURLToPath } from 'node:url';
import { assertHostIsolation } from '../../test/helpers/host-registry-account-bwrap.mjs';
try {
  await assertHostIsolation();
  const result = boundedSpawnSync(process.execPath, [fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url)),
    'run', '--config', 'config/vitest.host-isolation.config.js', ...process.argv.slice(2)], 'long',
  { cwd: fileURLToPath(new URL('../../', import.meta.url)), stdio: 'inherit', timeout: 600_000 });
  process.exitCode = result.status ?? 1;
} catch (error) {
  process.stderr.write(`${error.message}\n`); process.exitCode = 1;
}
