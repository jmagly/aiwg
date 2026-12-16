import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { createOpenBaoKvResolver } from '../../../../src/decision/openbao-kv-resolver.mjs';
let home: string, restore: () => void;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'jev-guard-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); });
afterEach(() => { restore(); rmSync(home, { recursive: true, force: true }); });
function guards(refusals: unknown[], revision = 1) {
  const directory = join(home, '.config/aiwg/security'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, 'key-registry.json'), JSON.stringify({ schemaVersion: 'aiwg.host-key-registry.v1', revision, tools: [], credentialInputs: [], providers: [], projects: [], jevRefusals: refusals, tombstones: [] }), { mode: 0o600 });
}
const config = { schemaVersion: 'openbao-kv-resolver-config/v1', addr: 'https://vault.example/', appRole: 'jev', tokenScript: '/unused', mount: 'kv', refs: { jev: { path: 'jev/key', field: 'token' } } };
const response = () => ({ status: 200, json: { data: { data: { token: 'synthetic-jev-only' } } } });
describe('guard applies to direct qualification resolver before token/cache/network access', () => {
  it('permits positive absence without signing/platform initialization', async () => {
    const resolver = createOpenBaoKvResolver(config, { tokenProvider: async () => 'test', request: async () => response() });
    expect(new TextDecoder().decode(await resolver.resolveCredential('jev'))).toBe('synthetic-jev-only');
    await resolver.dispose();
  });
  it('refuses a newly guarded cached reference without a second login or read', async () => {
    let logins = 0, reads = 0;
    const resolver = createOpenBaoKvResolver(config, { tokenProvider: async () => { logins++; return 'test'; }, request: async () => { reads++; return response(); } });
    guards([]);
    await resolver.resolveCredential('jev');
    guards([{ kind: 'kv-path', origin: 'https://vault.example', mount: 'kv', path: 'jev/key' }], 2);
    await expect(resolver.resolveCredential('jev')).rejects.toMatchObject({ code: 'JEV_SIGNING_CREDENTIAL_REFUSED' });
    expect([logins, reads]).toEqual([1, 1]);
    await resolver.dispose();
  });
  it('refuses post-await guard activation and caches no returned bytes', async () => {
    let release!: () => void, started!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const began = new Promise<void>(resolve => { started = resolve; });
    guards([]);
    const resolver = createOpenBaoKvResolver(config, { tokenProvider: async () => 'test', request: async () => { started(); await waiting; return response(); } });
    const pending = resolver.resolveCredential('jev'); await began;
    guards([{ kind: 'approle', origin: 'https://vault.example', authMount: 'alternate-auth', role: 'jev' }], 2); release();
    await expect(pending).rejects.toMatchObject({ code: 'JEV_SIGNING_CREDENTIAL_REFUSED' });
    await resolver.dispose();
  });
});
