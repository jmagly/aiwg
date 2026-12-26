// Credential registration cannot turn a signing file or private key directory into an auth input.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { publicRegistrationFixture } from '../../../fixtures/effects/public-registration.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';
import { sealOperation, terminalOperation } from '../../../../src/effects/host-registry/operation.js';
import { assertCredentialKeySeparation } from '../../../../src/effects/host-registry/credential-key-separation.js';
import { validateRegistry } from '../../../../src/effects/host-registry/schema.mjs';

let h: Awaited<ReturnType<typeof publicRegistrationFixture>>;
beforeEach(async () => {
  h = await publicRegistrationFixture(home => { vi.stubEnv('HOME', home); vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg')); });
});
afterEach(() => { h?.cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
it.each(['token-file', 'approle-role', 'approle-secret'])(
  'refuses a %s input at a registered signing file, without reading its contents', async id => {
    const before = await readRegistry();
    for (const mode of ['--dry-run', '--interactive']) {
      const result = await h.register('credential-input', { id, kind: 'private-file', path: h.routinePath }, mode);
      expect(result.body.reason).toBe('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
      expect((await readRegistry()).digest).toBe(before.digest);
    }
  });
it.each(['directory', 'nested', 'inside-file', 'next', 'symlink-file', 'symlink-directory'])(
  'refuses a credential input aliasing signing storage: %s', async kind => {
    let path = dirname(h.routinePath);
    if (kind === 'nested') path = join(path, 'nested', 'token');
    if (kind === 'inside-file') path = join(h.routinePath, 'token');
    if (kind === 'next') path = h.routinePath + '.next';
    if (kind.startsWith('symlink')) {
      path = join(h.home, 'credential-alias');
      symlinkSync(kind === 'symlink-file' ? h.routinePath : dirname(h.routinePath), path);
      if (kind === 'symlink-directory') path = join(path, 'nested-token');
    }
    const result = await h.register('credential-input', { id: 'token', kind: 'private-file', path });
    expect(result.body.reason).toBe('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
  });
it.each(['exact', 'symlink', 'directory'])(
  'refuses reverse registration of signing storage at an existing credential: %s', async kind => {
    const directory = join(h.home, 'credentials'); mkdirSync(directory, { mode: 0o700 });
    const credential = join(directory, 'token'); writeFileSync(credential, 'synthetic-token', { mode: 0o600 });
    expect((await h.register('credential-input', { id: 'token', kind: 'private-file', path: credential })).exitCode).toBe(0);
    let path = credential;
    if (kind === 'symlink') { path = join(h.home, 'signing-alias'); symlinkSync(credential, path); }
    if (kind === 'directory') path = join(directory, 'approval.key');
    const result = await h.register('provider', { ...h.approval(), path });
    expect(result.body.reason).toBe('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
  });
it('rechecks a credential symlink target before writing a frozen registration', async () => {
  const path = join(h.home, 'token-link'), target = join(h.home, 'token');
  writeFileSync(target, 'synthetic-token', { mode: 0o600 }); symlinkSync(target, path);
  const staged = await h.register('credential-input', { id: 'token', kind: 'private-file', path }, '--dry-run');
  expect(staged.exitCode, JSON.stringify(staged.body)).toBe(0);
  const prepared = await loadOperationProposal(staged.body.planDigest), before = await readRegistry();
  unlinkSync(path); symlinkSync(h.routinePath, path);
  await expect(terminalOperation(prepared, { confirm: async () => {} })).rejects.toThrow('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
  expect((await readRegistry()).digest).toBe(before.digest);
});
it('keeps ordinary file approval registration and separate credential directories available', async () => {
  const path = join(h.home, 'auth/token'); mkdirSync(dirname(path), { mode: 0o700 });
  writeFileSync(path, 'synthetic-token', { mode: 0o600 });
  expect((await h.register('credential-input', { id: 'token', kind: 'private-file', path })).exitCode).toBe(0);
  expect((await h.register('provider', h.approval())).exitCode).toBe(0);
});
it('does not reserve the whole home directory for a file key kept directly in it', async () => {
  vi.stubEnv('HOME', dirname(h.routinePath));
  copyFileSync(h.approval().path, join(h.home, 'approval.key')); const key = await h.register('provider', { ...h.approval(), path: join(h.home, 'approval.key') }); expect(key.exitCode, JSON.stringify(key.body)).toBe(0);
  const path = join(h.home, 'auth/token'); mkdirSync(dirname(path), { mode: 0o700 });
  writeFileSync(path, 'synthetic-token', { mode: 0o600 });
  const result = await h.register('credential-input', { id: 'token', kind: 'private-file', path });
  expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
  const collision = await h.register('credential-input', { id: 'token-file', kind: 'private-file', path: join(h.home, 'approval.key') });
  expect(collision.body.reason).toBe('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
});
it.each(['dot', 'dotdot', 'duplicate', 'symlink-dotdot'])(
  'refuses non-canonical credential paths at planning and registry validation: %s', async kind => {
    const alias = join(h.home, 'aliasdir'); mkdirSync(alias, { mode: 0o700 });
    mkdirSync(join(dirname(h.routinePath), 'sub'), { mode: 0o700 });
    symlinkSync(join(dirname(h.routinePath), 'sub'), join(alias, 'lnk'));
    const paths: Record<string, string> = { dot: `${h.home}/./token`, dotdot: `${h.home}/aliasdir/../token`,
      duplicate: `${h.home}//token`, 'symlink-dotdot': `${alias}/lnk/../routine.key` };
    const input = { id: 'token', kind: 'private-file' as const, path: paths[kind] }, before = await readRegistry();
    for (const mode of ['--dry-run', '--interactive']) {
      const result = await h.register('credential-input', input, mode);
      expect(result.body.reason).toBe('REGISTRY_SEMANTIC_INVALID');
    }
    before.registry.credentialInputs.push(input);
    expect(() => validateRegistry(before.registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
    expect((await readRegistry()).digest).toBe(before.digest);
  });
it('refuses the reproduced symlink/.. target during a frozen-plan recheck', async () => {
  const alias = join(h.home, 'aliasdir'); mkdirSync(alias, { mode: 0o700 });
  mkdirSync(join(dirname(h.routinePath), 'sub'), { mode: 0o700 });
  symlinkSync(join(dirname(h.routinePath), 'sub'), join(alias, 'lnk'));
  const target = join(h.home, 'token'), path = join(h.home, 'credential-link');
  writeFileSync(target, 'synthetic-token', { mode: 0o600 }); symlinkSync(target, path);
  const staged = await h.register('credential-input', { id: 'token', kind: 'private-file', path }, '--dry-run');
  expect(staged.exitCode).toBe(0);
  const prepared = await loadOperationProposal(staged.body.planDigest), before = await readRegistry();
  const raw = `${alias}/lnk/../routine.key`, input = prepared.registry.credentialInputs.find(i => i.id === 'token')!;
  if (input.kind !== 'private-file') throw new Error('fixture input');
  // A previously frozen candidate must also refuse the non-canonical locator itself.
  input.path = raw; sealOperation(prepared);
  await expect(prepared.recheck()).rejects.toThrow('REGISTRY_SEMANTIC_INVALID');
  input.path = path; sealOperation(prepared);
  unlinkSync(path); symlinkSync(raw, path);
  await expect(prepared.recheck()).rejects.toThrow('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
  await expect(loadOperationProposal(staged.body.planDigest)).rejects.toThrow('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
  expect((await readRegistry()).digest).toBe(before.digest);
});
it('HOME cannot exempt a signing directory from credential separation', async () => {
  vi.stubEnv('HOME', dirname(h.routinePath));
  const result = await h.register('credential-input', { id: 'token', kind: 'private-file', path: join(dirname(h.routinePath), 'token') });
  expect(result.body.reason).toBe('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
});
it.each(['onepassword', 'bitwarden'] as const)('narrows %s home/root directories but retains dedicated-directory protection', async kind => {
  const registry = (await readRegistry()).registry;
  const field = kind === 'onepassword' ? 'configDir' : 'stateDir';
  const input = { id: 'token', kind: 'private-file' as const, path: join(h.home, 'auth/token') };
  for (const directory of [h.home, '/']) {
    registry.providers = [{ ...h.approval(), kind, [field]: directory } as any];
    expect(() => assertCredentialKeySeparation(registry, input)).not.toThrow();
  }
  registry.providers = [{ ...h.approval(), kind, [field]: join(h.home, 'auth') } as any];
  expect(() => assertCredentialKeySeparation(registry, input)).toThrow('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
});
it.each(['tpm-credential', 'keychain'] as const)('protects the %s symlink target parent', async kind => {
  const path = join(h.home, 'key-link'); symlinkSync(h.routinePath, path);
  const registry = (await readRegistry()).registry;
  registry.providers = [{ ...h.approval(), kind, ...(kind === 'keychain' ? { keychainPath: path } : { blobPath: path }) } as any];
  expect(() => assertCredentialKeySeparation(registry, { id: 'token', kind: 'private-file', path: join(dirname(h.routinePath), 'token') }))
    .toThrow('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
});
it('keeps the root exemption for a directly stored file key', async () => {
  const registry = (await readRegistry()).registry;
  registry.providers = [{ ...h.approval(), path: '/synthetic-key-that-does-not-exist' }];
  expect(() => assertCredentialKeySeparation(registry, { id: 'token', kind: 'private-file', path: join(h.home, 'auth/token') })).not.toThrow();
});
