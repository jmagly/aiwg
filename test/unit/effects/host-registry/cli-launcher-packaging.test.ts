// The account launcher is a test fixture and must never become installed authority.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hostRegistryAccountHarness } from '../../../helpers/host-registry-account-bwrap.mjs';
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
describe('test-only CLI account packaging', () => {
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
