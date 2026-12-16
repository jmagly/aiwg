// The production CLI resolves its account through the sandbox passwd database.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostRegistryAccountHarness } from '../../../helpers/host-registry-account-bwrap.mjs';
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
describe('production CLI account context', () => {
  it('constructs production context from passwd and ignores external context arguments at the CLI entry', async () => {
    const harness = await hostRegistryAccountHarness(repo);
    try {
      const result = await harness.run(`
        import { accountContext } from '/package/dist/src/effects/host-registry/account-context.mjs';
        import { accountPaths } from '/package/dist/src/effects/host-registry/files.mjs';
        const environment = process.env;
        process.env = new Proxy({}, { get() { throw new Error('environment read'); }, ownKeys() { throw new Error('environment enumeration'); } });
        const originalLocation = accountPaths().registry;
        process.env = environment;
        process.env.HOME='/workspace'; process.env.XDG_CONFIG_HOME='/workspace';
        process.env.AIWG_CONFIG='/workspace'; process.env.AIWG_USER_REGISTRY_PATH='/workspace/registry';
        process.env.AIWG_HOST_REGISTRY_PATH='/workspace/registry'; process.env.AIWG_ACCOUNT_CONTEXT='{"home":"/workspace","uid":0}';
        process.env.AIWG_NO_UPDATE_CHECK='1';
        process.argv=['/runtime/node','/package/bin/aiwg.mjs','installation','show','--account-context','{"home":"/workspace","uid":0}'];
        process.on('exit', () => console.log('ACCOUNT_RESULT='+JSON.stringify({ context:accountContext(), registry:accountPaths().registry, originalLocation })));
        await import('/package/bin/aiwg.mjs');
      `);
      const record = JSON.parse(result.stdout.split('ACCOUNT_RESULT=')[1]);
      expect(record.context.home).toBe('/fixture-home');
      expect(record.context.allowTmpfs).toBe(false);
      expect(record.registry).toBe('/fixture-home/.config/aiwg/security/key-registry.json');
      expect(record.originalLocation).toBe(record.registry);
      expect(readFileSync(join(repo, 'bin/aiwg.mjs'), 'utf8')).not.toMatch(/JSON\.parse\([^)]*(?:accountContext|ACCOUNT_CONTEXT)/);
    } finally { await harness.cleanup(); }
  });
});
