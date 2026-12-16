import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { readRegistry, readJevRegistry, assertRuntimeDowngradeAllowed } from '../../../../src/effects/host-registry/store.mjs';
import { parseProtectedJson } from '../../../../src/effects/host-registry/json.mjs';
import { initializeSecurityDirectory } from '../../../../src/effects/host-registry/initialize.mjs';
import { guardJevCredential } from '../../../../src/effects/host-registry/jev-guard.mjs';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
const fixture = JSON.parse(fs.readFileSync(new URL('../../../fixtures/host-registry/schema/valid-empty.json', import.meta.url), 'utf8'));
let home: string, security: string, registry: string, restore: () => void;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'registry-unit-'));
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  security = join(home, '.config/aiwg/security');
  mkdirSync(security, { recursive: true, mode: 0o700 });
  registry = join(security, 'key-registry.json');
});
afterEach(() => { restore(); rmSync(home, { recursive: true, force: true }); });
function write(value: unknown = fixture) { writeFileSync(registry, JSON.stringify(value), { mode: 0o600 }); }
describe('fixed host registry reader', () => {
  it('refuses missing for signing, permits Jev without initializing anything', async () => {
    await expect(readRegistry()).rejects.toMatchObject({ code: 'REGISTRY_MISSING' });
    expect(await readJevRegistry()).toBeNull();
    rmSync(join(home, '.config'), { recursive: true });
    expect(await readJevRegistry()).toBeNull();
    expect(fs.existsSync(join(home, '.config'))).toBe(false);
  });
  it('initializes directories only on explicit enrollment preparation', async () => {
    rmSync(join(home, '.config'), { recursive: true });
    const paths = initializeSecurityDirectory({});
    expect(paths.security).toBe(security);
    expect(fs.statSync(security).mode & 0o7777).toBe(0o700);
    expect(fs.readdirSync(security)).toEqual([]);
    chmodSync(security, 0o755);
    expect(() => initializeSecurityDirectory({})).toThrow('REGISTRY_DIRECTORY_MODE');
    expect(fs.statSync(security).mode & 0o7777).toBe(0o755);
  });
  it.each(['linux', 'darwin', 'win32'])('allows no-registry Jev on %s before signing filesystem checks', async platform => {
    const original = runtime.platform; runtime.platform = () => platform;
    try { expect(await readJevRegistry()).toBeNull(); } finally { runtime.platform = original; }
  });
  it('ignores HOME, XDG and project values; accepts 0600 and 0400 reads', async () => {
    write();
    expect((await readRegistry()).registry).toEqual(fixture);
    chmodSync(registry, 0o400);
    expect((await readRegistry()).registry.revision).toBe(1);
    expect(fs.readdirSync(security)).toEqual(['key-registry.json']);
  });
  it.each([0o644, 0o660, 0o000, 0o4600])('refuses file mode %s', async mode => {
    write(); chmodSync(registry, mode);
    await expect(readRegistry()).rejects.toMatchObject({ code: 'REGISTRY_FILE_UNSAFE' });
  });
  it.each([0o755, 0o770, 0o1700])('refuses security directory mode %s', async mode => {
    write(); chmodSync(security, mode);
    await expect(readRegistry()).rejects.toBeDefined();
  });
  it.each(['file', 'dangling', 'ancestor'])('refuses %s symlink without interpreting it as absence', async kind => {
    if (kind === 'ancestor') { rmSync(security, { recursive: true }); symlinkSync('/nonexistent-fixture', security); }
    else { writeFileSync(join(home, 'other'), '{}'); symlinkSync(kind === 'file' ? join(home, 'other') : join(home, 'missing'), registry); }
    await expect(readJevRegistry()).rejects.toMatchObject({ code: 'REGISTRY_SYMLINK' });
  });
  it('refuses hardlinks and wrong owner before parsing', async () => {
    write(); linkSync(registry, join(home, 'hardlink'));
    await expect(readRegistry()).rejects.toMatchObject({ code: 'REGISTRY_FILE_UNSAFE' });
    fs.unlinkSync(join(home, 'hardlink'));
    const previous = runtime.fs;
    runtime.fs = { ...previous, lstatSync(path: string, ...args: unknown[]) {
      const st = previous.lstatSync(path, ...args);
      return path === registry ? new Proxy(st, { get: (o, k) => k === 'uid' ? o.uid + 1 : typeof o[k] === 'function' ? o[k].bind(o) : o[k] }) : st;
    } };
    await expect(readRegistry()).rejects.toMatchObject({ code: 'REGISTRY_FILE_UNSAFE' });
  });
  it.each(['{', '{"revision":1,"revision":2}', '{"__proto__":{}}', '{"n":9007199254740992}', '{"n":1e999}', '{"n":1.5}'])('refuses malformed JSON %s', async text => {
    writeFileSync(registry, text, { mode: 0o600 });
    await expect(readRegistry()).rejects.toMatchObject({ code: 'REGISTRY_JSON_INVALID' });
  });
  it('refuses malformed UTF-8, excessive depth and oversized reads', async () => {
    expect(() => parseProtectedJson(Buffer.from([0xff]))).toThrow('REGISTRY_JSON_INVALID');
    expect(() => parseProtectedJson(Buffer.from('['.repeat(34) + '0' + ']'.repeat(34)))).toThrow('REGISTRY_DEPTH_LIMIT');
    writeFileSync(registry, Buffer.alloc(1024 * 1024 + 1), { mode: 0o600 });
    await expect(readRegistry()).rejects.toBeDefined();
  });
  it('refuses newer schema and preserves bytes', async () => {
    write({ ...fixture, schemaVersion: 'aiwg.host-key-registry.v2' });
    const before = fs.readFileSync(registry);
    await expect(readRegistry()).rejects.toMatchObject({ code: 'UNSUPPORTED_REGISTRY_VERSION', exitCode: 2 });
    expect(fs.readFileSync(registry)).toEqual(before);
  });
  it('refuses unknown journals including when the registry is absent', async () => {
    writeFileSync(join(security, 'transaction.json'), '{"schemaVersion":"aiwg.host-key-transaction.v2"}', { mode: 0o600 });
    await expect(readJevRegistry()).rejects.toMatchObject({ code: 'UNSUPPORTED_TRANSACTION_VERSION', exitCode: 2 });
  });
  it('blocks pending transactions and refuses requested managed-runtime downgrade after enrollment', async () => {
    write();
    const journal = fs.readFileSync(new URL('../../../fixtures/host-registry/schema/valid-journal-shape-only.json', import.meta.url));
    writeFileSync(join(security, 'transaction.json'), journal, { mode: 0o600 });
    await expect(readRegistry()).rejects.toMatchObject({ code: 'HOST_TRANSACTION_PENDING' });
    fs.unlinkSync(join(security, 'transaction.json'));
    const enrolled = JSON.parse(fs.readFileSync(new URL('../../../fixtures/host-registry/schema/valid-dormant-subsystems.json', import.meta.url), 'utf8'));
    write(enrolled);
    await expect(assertRuntimeDowngradeAllowed()).rejects.toMatchObject({ code: 'UNSUPPORTED_SIGNING_RUNTIME_DOWNGRADE' });
  });
  it('matches role across auth mounts and exact KV regardless field/version', async () => {
    const origin = 'https://vault.example';
    write({ ...fixture, jevRefusals: [{ kind: 'approle', origin, authMount: 'other', role: 'signer' }, { kind: 'kv-path', origin, mount: 'kv', path: 'signing/key' }] });
    await expect(guardJevCredential({ origin, role: 'signer', mount: 'kv', path: 'jev/key' })).rejects.toMatchObject({ code: 'JEV_SIGNING_CREDENTIAL_REFUSED' });
    await expect(guardJevCredential({ origin, role: 'jev', mount: 'kv', path: 'signing/key' })).rejects.toMatchObject({ code: 'JEV_SIGNING_CREDENTIAL_REFUSED' });
    expect(await guardJevCredential({ origin, role: 'jev', mount: 'kv', path: 'jev/key' })).toMatch(/^sha256:/);
  });
});
