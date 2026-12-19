// Signing AppRole tuples refuse Jev before its cache, CA, native store or transport.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { resolveOpenBaoJev } from '../../../src/decision/openbao-runtime.js';
import { createOpenBaoKvResolver } from '../../../src/decision/openbao-kv-resolver.mjs';
let home: string, restore: () => void;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'jev-signing-guard-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); });
afterEach(() => { restore(); rmSync(home, { recursive: true, force: true }); });
function registry(refuse: boolean) {
  const directory = join(home, '.config/aiwg/security'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, 'key-registry.json'), JSON.stringify({ schemaVersion: 'aiwg.host-key-registry.v1', revision: refuse ? 2 : 1,
    tools: [], credentialInputs: [], providers: [], projects: [], tombstones: [],
    jevRefusals: refuse ? [{ kind: 'approle', origin: 'https://bao.example', authMount: 'signing-only', role: 'signer' }] : [] }), { mode: 0o600 });
}
it('blocks the signing tuple before a nonexistent CA read or native input lookup', async () => {
  registry(true);
  await expect(resolveOpenBaoJev({ source: 'openbao', addr: 'https://bao.example/', path: 'kv/data/jev', field: 'token',
    auth: { method: 'approle', role: 'signer' } }, { BAO_CACERT: join(home, 'must-not-open') }))
    .rejects.toMatchObject({ registryReason: 'JEV_SIGNING_CREDENTIAL_REFUSED' });
});
it('blocks an AppRole tuple before returning a cached value, across auth mounts', async () => {
  registry(false);
  const login = vi.fn(async () => 'synthetic'), request = vi.fn(async () => ({ status: 200, json: { data: { data: { value: 'synthetic' } } } }));
  const resolver = createOpenBaoKvResolver({ schemaVersion: 'openbao-kv-resolver-config/v1', addr: 'https://bao.example/', appRole: 'signer',
    tokenScript: '/unused', mount: 'kv', refs: { jev: { path: 'jev' } } }, { tokenProvider: login, request });
  await resolver.resolveCredential('jev'); registry(true);
  await expect(resolver.resolveCredential('jev')).rejects.toMatchObject({ code: 'JEV_SIGNING_CREDENTIAL_REFUSED' });
  expect(login).toHaveBeenCalledTimes(1); expect(request).toHaveBeenCalledTimes(1); await resolver.dispose();
});
