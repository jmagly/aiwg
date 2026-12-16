// Account location is a trusted in-process value; external CLI/env inputs carry no authority.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountContext, withAccountContext, type AccountContext } from '../../../../src/effects/host-registry/account-context.mjs';
import { accountPaths } from '../../../../src/effects/host-registry/files.mjs';
import { readJevRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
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

});
