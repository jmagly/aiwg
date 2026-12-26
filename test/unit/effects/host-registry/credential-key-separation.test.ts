// Credential registration cannot turn a signing file or private key directory into an auth input.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { publicRegistrationFixture } from '../../../fixtures/effects/public-registration.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';
import { terminalOperation } from '../../../../src/effects/host-registry/operation.js';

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
  copyFileSync(h.approval().path, join(h.home, 'approval.key')); const key = await h.register('provider', { ...h.approval(), path: join(h.home, 'approval.key') }); expect(key.exitCode, JSON.stringify(key.body)).toBe(0);
  const path = join(h.home, 'auth/token'); mkdirSync(dirname(path), { mode: 0o700 });
  writeFileSync(path, 'synthetic-token', { mode: 0o600 });
  const result = await h.register('credential-input', { id: 'token', kind: 'private-file', path });
  expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
  const collision = await h.register('credential-input', { id: 'token-file', kind: 'private-file', path: join(h.home, 'approval.key') });
  expect(collision.body.reason).toBe('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
});
