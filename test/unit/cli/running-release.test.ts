/** Both published packages must recognize their own release, or every refresh looks like an update. */
import { afterEach, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const source = path.resolve(import.meta.dirname, '../../../dist/src/cli/running-release.js');
let root: string | undefined;
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); });

it.each(['aiwg', '@aiwg/cli'])('reads the release of an installed %s package', name => {
  root = mkdtempSync(path.join(tmpdir(), 'aiwg-running-release-'));
  mkdirSync(path.join(root, 'dist/src/cli'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name, version: '2.3.4', type: 'module' }));
  const script = `import { copyFileSync } from 'node:fs'; copyFileSync(${JSON.stringify(source)}, 'dist/src/cli/running-release.js');
console.log((await import(process.cwd() + '/dist/src/cli/running-release.js')).RUNNING_RELEASE);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script],
    { cwd: root, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
  expect(result.stdout.trim(), result.stderr).toBe('2.3.4');
});
