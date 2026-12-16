// The account launcher is a test fixture and must never become installed authority.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hostRegistryAccountHarness } from '../../../helpers/host-registry-account-bwrap.mjs';
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
describe('test-only CLI account packaging', () => {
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
    expect(paths).not.toContain('tools/testing/run-host-isolation.mjs');
    expect(paths.filter(path => path.includes('aiwg-cli-test-account') || path.includes('cli-test-signing'))).toEqual([]);
    // Some data fixtures ship on purpose (package.json files list); no test code or helper may ship.
    expect(paths.filter(path => path.startsWith('test/helpers/'))).toEqual([]);
    expect(paths.filter(path => path.startsWith('test/') && /\.(?:[cm]?[jt]s|tsx?)$/.test(path))).toEqual([]);
  }, 150_000);
  it('ignores external account-context argv and variables in the shipped entry', async () => {
    const fixture = await hostRegistryAccountHarness(repo);
    try {
      const result = await fixture.run(`
        import {accountContext} from '/package/dist/src/effects/host-registry/account-context.mjs';
        import {accountPaths} from '/package/dist/src/effects/host-registry/files.mjs';
        process.env.AIWG_ACCOUNT_CONTEXT='/workspace/unreadable-account.json';
        process.env.AIWG_NO_UPDATE_CHECK='1';
        process.argv=['/runtime/node','/package/bin/aiwg.mjs','installation','show','--account-context','/workspace/unreadable-account.json'];
        process.on('exit', () => console.log('ACCOUNT='+JSON.stringify({home:accountContext().home,path:accountPaths().registry})));
        await import('/package/bin/aiwg.mjs');
      `);
      expect(JSON.parse(result.stdout.split('ACCOUNT=')[1])).toEqual({ home: '/fixture-home', path: '/fixture-home/.config/aiwg/security/key-registry.json' });
      expect(readFileSync(new URL('../../../../bin/aiwg.mjs', import.meta.url), 'utf8')).not.toMatch(/withAccountContext|ACCOUNT_CONTEXT|--account-context/);
    } finally { await fixture.cleanup(); }
  });
});
