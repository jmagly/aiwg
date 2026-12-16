// Account location is a trusted in-process value; external CLI/env inputs carry no authority.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountContext, withAccountContext, type AccountContext } from '../../../../src/effects/host-registry/account-context.mjs';
import { accountPaths } from '../../../../src/effects/host-registry/files.mjs';
import { readJevRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { hostRegistryAccountHarness } from '../../../helpers/host-registry-account-bwrap.mjs';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const context = (home: string): AccountContext => ({ home, uid: process.getuid!(), allowTmpfs: true,
  platformPaths: { runtimeDirectory: join(home, 'run'), keychain: join(home, 'keychain') } });

describe('in-process account contexts', () => {
  it('takes the same fixed relative registry path for directly supplied contexts', async () => {
    const home = mkdtempSync(join(tmpdir(), 'account-context-'));
    const restore = installHostRegistryUnitAccount(home, runtime, { allowTmpfs: true });
    try {
      const temporary = context(home);
      expect(accountPaths(temporary).registry).toBe(join(home, '.config/aiwg/security/key-registry.json'));
      expect(await readJevRegistry(temporary)).toBeNull();
      expect(() => accountPaths({ ...temporary, home: 'relative' })).toThrow('ACCOUNT_IDENTITY_UNAVAILABLE');
      expect(() => accountPaths(null as never)).toThrow('ACCOUNT_IDENTITY_UNAVAILABLE');
      expect(() => accountPaths({ ...temporary, platformPaths: { ...temporary.platformPaths, keychain: 'relative' } })).toThrow('ACCOUNT_IDENTITY_UNAVAILABLE');
    } finally { restore(); rmSync(home, { recursive: true, force: true }); }
  });
  it('keeps concurrent async account scopes separate and restores after rejection', async () => {
    const before = accountPaths().registry;
    const a = context('/synthetic/a'), b = context('/synthetic/b');
    const observed = await Promise.all([a, b].map(value => withAccountContext(value, async () => {
      await Promise.resolve(); return accountPaths().registry;
    })));
    expect(observed).toEqual([a, b].map(value => join(value.home, '.config/aiwg/security/key-registry.json')));
    await expect(withAccountContext(a, async () => { throw new Error('synthetic'); })).rejects.toThrow('synthetic');
    expect(accountPaths().registry).toBe(before);
  });
  it('consults no environment variable, including names not known to the implementation', () => {
    const before = process.env, expected = accountPaths().registry;
    try {
      process.env = new Proxy({}, { get() { throw new Error('environment read'); }, ownKeys() { throw new Error('environment enumeration'); } });
      expect(accountPaths().registry).toBe(expected);
    } finally { process.env = before; }
  });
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
