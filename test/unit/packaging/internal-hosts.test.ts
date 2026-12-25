// Scan the exact npm manifests, including compiled and extensionless package contents.
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createTemporaryHome } from '../../helpers/temporary-home.mjs';
import { buildCliPackage } from '../../../tools/release/build-cli-package.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
// Synthetic forbidden-string fixtures; these values must never appear in shipped files.
const forbidden = ['s9.internal', 'integrolabs.internal', 'dev/itops', 'kv_internal/', 'integro-labs-root-ca'];

async function packedLeaks(directory: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const { stdout } = await promisify(execFile)('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: directory, env, maxBuffer: 64 * 1024 * 1024, timeout: 120_000,
  });
  const [manifest] = JSON.parse(stdout);
  expect(manifest.files.length).toBeGreaterThan(0);
  const leaks: string[] = [];
  for (const { path: filename } of manifest.files) {
    const contents = await readFile(path.join(directory, filename));
    for (const value of forbidden) if (contents.includes(Buffer.from(value))) leaks.push(`${filename}: ${value}`);
  }
  return leaks;
}

describe('packed packages contain no internal host names or paths', () => {
  it('scans every file included by the root package', async () => {
    const home = createTemporaryHome('aiwg-packed-hosts-');
    try { expect(await packedLeaks(root, { ...process.env, ...home.env })).toEqual([]); }
    finally { home.cleanup(); }
  }, 120_000);

  it('scans the lightweight CLI package using its own files manifest', async () => {
    const home = createTemporaryHome('aiwg-cli-packed-hosts-');
    try {
      const stage = path.join(home.home, 'package');
      await buildCliPackage({ outputDir: stage });
      expect(await packedLeaks(stage, { ...process.env, ...home.env })).toEqual([]);
    } finally { home.cleanup(); }
  }, 120_000);

  it('detects all forbidden strings in packed bytes and honors npm exclusions', async () => {
    const home = createTemporaryHome('aiwg-packed-hosts-fixture-');
    try {
      const fixture = path.join(home.home, 'fixture');
      await mkdir(path.join(fixture, 'test'), { recursive: true });
      await writeFile(path.join(fixture, 'package.json'), JSON.stringify({ name: 'synthetic-host-scan', version: '1.0.0', files: ['payload'] }));
      await writeFile(path.join(fixture, 'payload'), Buffer.from(`\0${forbidden.join('\0')}`));
      await writeFile(path.join(fixture, 'test', 'excluded'), forbidden.join(' '));
      expect(await packedLeaks(fixture, { ...process.env, ...home.env })).toEqual(forbidden.map(value => `payload: ${value}`));
      await writeFile(path.join(fixture, 'payload'), 'https://vault.example.com');
      expect(await packedLeaks(fixture, { ...process.env, ...home.env })).toEqual([]);
    } finally { home.cleanup(); }
  }, 120_000);
});
