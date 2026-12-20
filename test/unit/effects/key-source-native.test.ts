// T05: a native lookup failure never means permission to create or replace a key.
import { afterEach, expect, it, vi } from 'vitest';
import { readExistingNativeKey } from '../../../src/effects/registered-native.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { publicSpkiDer, secret } from '../../fixtures/effects/key-source-inputs.js';
vi.mock('../../../src/effects/host-registry/native-tool.js', () => ({ assertNativeTool: vi.fn() }));
vi.mock('../../../src/effects/host-registry/environment.mjs', () => ({ signingPreflight: vi.fn(), linuxNativeEnvironment: () => ({ HOME: '/disposable', LC_ALL: 'C' }), macOsKeychainRead: vi.fn() }));
afterEach(() => vi.restoreAllMocks());
it.each(['silent-exit1', 'nonempty-exit1', 'empty-success', 'no-bus', 'cancelled', 'locked', 'ambiguous', 'first-match-success', 'unique-looking-success'])('refuses %s because the pinned helper cannot prove uniqueness, with no writes or fallback', async mode => {
  vi.spyOn(runtime, 'platform').mockReturnValue('linux');
  const calls: string[][] = [];
  vi.spyOn(runtime, 'exec').mockImplementation((_file: string, args: string[]) => {
    calls.push(args);
    if (mode === 'empty-success') return '';
    if (mode.endsWith('success')) return secret;
    throw Object.assign(new Error(mode === 'silent-exit1' ? '' : 'synthetic-native-secret-canary'), { status: 1 });
  });
  const provider: any = { kind: 'keychain', id: 'native', service: 'effects.aiwg.io', account: 'ledger/fixture', access: 'read-only', encoding: 'pkcs8-base64', publicSpkiDer };
  const tool: any = { path: '/pinned/secret-tool' };
  await expect(readExistingNativeKey(provider, tool, {})).rejects.toMatchObject({ reason: 'source-manager-refused', exitCode: 1 });
  expect(calls).toEqual([]);
});

it('keeps adopted Linux legacy-auto reads available while new KeePassXC/native sources refuse', async () => {
  vi.spyOn(runtime, 'platform').mockReturnValue('linux');
  const exec = vi.spyOn(runtime, 'exec').mockReturnValue(secret);
  const provider: any = { kind: 'keychain', id: 'native', service: 'effects.aiwg.io', account: 'ledger/fixture', access: 'read-only', encoding: 'legacy-auto', publicSpkiDer };
  const tool: any = { path: '/pinned/secret-tool' };
  const signer = await readExistingNativeKey(provider, tool, {});
  expect(signer.publicKey).toBe(publicSpkiDer);
  expect((await signer.sign(Buffer.from('adopted'))).length).toBe(64);
  expect(exec).toHaveBeenCalledTimes(1);
  await expect(readExistingNativeKey({ ...provider, encoding: 'pkcs8-base64' }, tool, {})).rejects.toMatchObject({ reason: 'source-manager-refused' });
  expect(exec).toHaveBeenCalledTimes(1);
});
