// Native credential coordinates cannot name any registered signing key, in either writer direction.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import * as nativeTools from '../../../../src/effects/host-registry/native-tool.js';
import { canonicalBytes } from '../../../../src/effects/host-registry/json.mjs';
import { join } from 'node:path';
import { publicRegistrationFixture } from '../../../fixtures/effects/public-registration.js';
import { nativeAdoption, nativeInput, nativeToolRecord } from '../../../fixtures/effects/native-adoption.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import * as separation from '../../../../src/effects/host-registry/credential-key-separation.js';
import { assertTransitCredentialKeySeparation } from '../../../../src/effects/host-registry/transit-credential-separation.js';
import { HostRegistryError } from '../../../../src/effects/host-registry/errors.mjs';
import { assertCredentialKeySeparation } from '../../../../src/effects/host-registry/credential-key-separation.js';
import { prepareAdoption } from '../../../../src/effects/host-registry/adopt.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { terminalOperation } from '../../../../src/effects/host-registry/operation.js';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { accountPaths } from '../../../../src/effects/host-registry/files.mjs';
vi.mock('../../../../src/effects/host-registry/native-tool.js', () => ({
  nativeTool: () => ({ id: 'os-secret-tool', path: '/usr/bin/secret-tool', digest: `sha256:${'1'.repeat(64)}`,
    version: 'os-native-v2', ownerUid: 0, mode: 0o755, dependencies: [] }), assertNativeTool: vi.fn(),
}));
let h: Awaited<ReturnType<typeof publicRegistrationFixture>>;
beforeEach(async () => {
  h = await publicRegistrationFixture(home => { vi.stubEnv('HOME', home); vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg')); });
  vi.spyOn(runtime, 'platform').mockReturnValue('linux');
});
afterEach(() => { h?.cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
it('refuses the supported adopt-then-register reproduction without native reads or registry writes', async () => {
  const native = await nativeAdoption(h), adopted = await native.adopt();
  expect(adopted.exitCode, JSON.stringify(adopted.body)).toBe(0);
  const before = await readRegistry(), exec = vi.spyOn(runtime, 'exec');
  for (const mode of ['--dry-run', '--interactive']) {
    const result = await h.register('credential-input', nativeInput(), mode);
    expect(result.body.reason).toBe('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
  }
  expect(exec).not.toHaveBeenCalled(); expect((await readRegistry()).digest).toBe(before.digest);
  expect((await h.register('credential-input', nativeInput('other'))).exitCode).toBe(0);
});
it('refuses signing registration and legacy adoption at an existing native input', async () => {
  expect((await h.register('tool', nativeToolRecord)).exitCode).toBe(0);
  expect((await h.register('credential-input', nativeInput())).exitCode).toBe(0);
  const before = await readRegistry(), native = await nativeAdoption(h);
  for (const mode of ['--dry-run', '--interactive']) {
    const adopted = await native.adopt(mode); expect(adopted.body.reason).toBe('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
    const result = await h.register('provider', { id: 'new-native', kind: 'keychain', service: nativeInput().service,
      account: nativeInput().account, toolRef: nativeToolRecord.id, encoding: 'pkcs8-base64', access: 'read-only',
      publicSpkiDer: h.routineKey.publicKey, qualification: null, interaction: 'none', escrowLocations: [] }, mode);
    expect(result.body.reason).toBe('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
  }
  expect((await readRegistry()).digest).toBe(before.digest);
});
it('rechecks native signing coordinates on a prepared adoption before commit', async () => {
  expect((await h.register('tool', nativeToolRecord)).exitCode).toBe(0);
  expect((await h.register('credential-input', nativeInput('other'))).exitCode).toBe(0);
  const native = await nativeAdoption(h), prepared = await prepareAdoption(parseRegistryArgs([...native.args, '--dry-run']));
  const key = prepared.registry.providers.find(p => p.id === 'native-key')!;
  if (key.kind !== 'keychain') throw new Error('fixture key');
  key.account = nativeInput('other').account;
  await expect(prepared.recheck()).rejects.toThrow('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
});
it('rechecks native input registration in a frozen proposal', async () => {
  const native = await nativeAdoption(h); expect((await native.adopt()).exitCode).toBe(0);
  const staged = await h.register('credential-input', nativeInput('other'), '--dry-run'); expect(staged.exitCode).toBe(0);
  const prepared = await loadOperationProposal(staged.body.planDigest), input = prepared.registry.credentialInputs.at(-1)!;
  if (input.kind !== 'native') throw new Error('fixture input');
  input.account = nativeInput().account;
  // The closed frozen diff must re-run separation before semantic/identity validation.
  const { sealOperation } = await import('../../../../src/effects/host-registry/operation.js'); sealOperation(prepared);
  await expect(terminalOperation(prepared, { confirm: async () => {} })).rejects.toThrow('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
});
it.each(['linux', 'darwin'] as const)('compares %s lookup coordinates exactly, ignoring tool identity', async platform => {
  const native = await nativeAdoption(h); expect((await native.adopt()).exitCode).toBe(0);
  const { registry } = await readRegistry(), key = registry.providers.find(p => p.id === 'native-key')!;
  if (key.kind !== 'keychain') throw new Error('fixture key');
  key.keychainPath = accountPaths().context.platformPaths.keychain;
  vi.spyOn(runtime, 'platform').mockReturnValue(platform);
  expect(() => assertCredentialKeySeparation(registry, { ...nativeInput(), toolRef: 'another-tool' }))
    .toThrow('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
  for (const change of [{ service: 'AIWG.effect-signing.inputs' }, { account: 'input/other' }, { account: 'input/role ' }]) {
    expect(() => assertCredentialKeySeparation(registry, { ...nativeInput(), ...change } as any)).not.toThrow();
  }
  if (platform === 'darwin') {
    key.keychainPath = join(h.home, 'different.keychain-db');
    expect(() => assertCredentialKeySeparation(registry, nativeInput())).not.toThrow();
  }
});

it('maps collision codes independently of their public error message', async () => {
  const { registry } = await readRegistry(); registry.credentialInputs.push(nativeInput());
  const code = 'CREDENTIAL_INPUT_SIGNING_KEY_COLLISION';
  vi.spyOn(separation, 'assertCredentialKeySeparation').mockImplementation(() => {
    throw Object.assign(new HostRegistryError(code), { message: 'different value-free explanation' });
  });
  const provider = { auth: { method: 'approle', roleIdRef: 'role', secretIdRef: 'secret' } } as any;
  expect(() => assertTransitCredentialKeySeparation(registry, provider)).toThrow(expect.objectContaining({ code: 'integrity', reason: code }));
});

it('refuses a stored native collision on the supported tool rebind recheck before store reads', async () => {
  const native = await nativeAdoption(h); expect((await native.adopt()).exitCode).toBe(0);
  const view = await readRegistry(); view.registry.credentialInputs.push(nativeInput());
  writeFileSync(join(h.home, '.config/aiwg/security/key-registry.json'), canonicalBytes(view.registry));
  vi.spyOn(nativeTools, 'nativeTool').mockReturnValue({ ...nativeToolRecord, digest: `sha256:${'2'.repeat(64)}` });
  const before = await readRegistry(), exec = vi.spyOn(runtime, 'exec');
  for (const mode of ['--dry-run', '--interactive']) {
    const result = await h.run(['rebind', '--workspace', native.workspace, '--repin-tool', mode]);
    expect(result.body.reason).toBe('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
  }
  expect(exec).not.toHaveBeenCalled(); expect((await readRegistry()).digest).toBe(before.digest);
});
