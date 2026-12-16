// Package exclusions belong to the default container lane.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
const repo = fileURLToPath(new URL('../../../', import.meta.url));
describe('test-only account packaging exclusions', () => {
  it('omits the launcher, test helpers and test code from npm pack --dry-run --json', () => {
    // Skip prepack's release index generation; packing the current tree is read-only.
    const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], {
      cwd: repo, encoding: 'utf8', timeout: 120_000, maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, npm_config_ignore_scripts: 'true', npm_config_offline: 'true' },
    }));
    const paths = packed[0].files.map((file: { path: string }) => file.path) as string[];
    expect(paths).toContain('bin/aiwg.mjs');
    expect(paths).toContain('tools/testing/macos-signing-qualification.sh');
    expect(paths).toContain('tools/testing/macos-signing-qualification.mjs');
    expect(paths).not.toContain('tools/testing/host-isolation-qualification.mjs');
    expect(paths).not.toContain('tools/testing/host-isolation-cleanliness.mjs');
    expect(paths).not.toContain('tools/testing/run-host-isolation.mjs');
    expect(paths.filter(path => path.includes('aiwg-cli-test-account') || path.includes('cli-test-signing'))).toEqual([]);
    // Some data fixtures ship on purpose (package.json files list); no test code or helper may ship.
    expect(paths.filter(path => path.startsWith('test/helpers/'))).toEqual([]);
    expect(paths.filter(path => path.startsWith('test/') && /\.(?:[cm]?[jt]s|tsx?)$/.test(path))).toEqual([]);
  }, 150_000);
});
