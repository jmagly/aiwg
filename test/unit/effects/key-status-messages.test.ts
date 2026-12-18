// Synthetic keys and an isolated account exercise the human status/exit contract.
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FileSecretStore } from '../../../src/auth/credential-store.js';
import { effectSession, openLedger } from '../../../src/effects/host.js';
import { recordIntent } from '../../../src/effects/ledger.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { authorizationRoot, installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { makeEnv, type Env } from '../cli/handlers/effect-test-helpers.js';
import { testKey } from './helpers.js';

let env: Env, restore: () => void;
const secret = (name = 'a') => testKey(name).export({ format: 'der', type: 'pkcs8' }).toString('base64');
beforeEach(() => {
  env = makeEnv(); restore = installHostRegistryUnitAccount(env.root, undefined, { allowTmpfs: true });
  env.deps.clock = () => Date.parse('2026-09-25T10:00:00Z');
});
afterEach(() => { restore(); rmSync(env.root, { recursive: true, force: true }); });
function configure(keyProvider: Record<string, string>) {
  const path = join(env.project, '.aiwg/aiwg.config'), config = JSON.parse(readFileSync(path, 'utf8'));
  config.effects.keyProvider = keyProvider; writeFileSync(path, JSON.stringify(config));
}
function fileProvider(path: string) {
  configure({ type: 'file', path });
  return { keyStore: (role: 'current' | 'next') => new FileSecretStore(role === 'next' ? path + '.next' : path, true) };
}

it.each(['permissions', 'symlink', 'directory', 'missing'] as const)('gives a plain cause and fix for %s', async state => {
  const path = join(env.root, 'approval.key'), deps = fileProvider(path);
  if (state === 'permissions') { writeFileSync(path, secret(), { mode: 0o600 }); chmodSync(path, 0o644); }
  if (state === 'symlink') symlinkSync(join(env.root, 'absent'), path);
  if (state === 'directory') mkdirSync(path);
  const shortCause = { permissions: 'wrong permissions', symlink: 'symbolic link', directory: 'not a regular file', missing: 'missing file' }[state];
  const text = await env.run(['keys', 'status'], deps);
  const json = await env.run(['keys', 'status', '--json', '--verbose'], deps);
  expect(text.exitCode).toBe(1); expect(json.json.keys[0].shortCause).toBe(shortCause);
  expect(text.raw).toContain(`Status:      ${state === 'missing' ? 'missing' : "can't read"}: ${shortCause}`);
  if (state === 'permissions') expect(text.raw.split('\n')[0]).toBe(`This project can't sign approvals: AIWG can't read the key file at ${path}. Only you may be able to read it. Fix it with: chmod 600 ${path}`);
  else expect(text.raw).toContain(state === 'missing' ? 'Restore the original key' : 'Restore the original key as a regular file');
  for (const result of [text, json]) {
    expect(result.raw).not.toContain('Effect ledger'); expect(result.raw).not.toContain(secret());
  }
});

it('explains shared file keys and requires explicit custom ledger initialization', async () => {
  const path = join(env.root, 'shared.key'), deps = fileProvider(path);
  writeFileSync(path, secret(), { mode: 0o600 });
  expect((await env.run(['keys', 'init'], deps)).exitCode).toBe(0);
  const result = await env.run(['keys', 'status', '--json'], deps);
  expect(result.json.keys[0]).toMatchObject({ status: 'ready', ledgerExists: false });
  expect(result.json.keys[0].activeFingerprint).toBeUndefined();
  const text = (await env.run(['keys', 'status'], deps)).raw;
  expect(text).toContain('Initialize the ledger with aiwg effect keys init --subsystem custom before signing.');
  expect(text).toContain('share one key file through effects.keyProvider.path');
  expect(existsSync(env.ledgerDir('custom'))).toBe(false);
  const ledger = openLedger(await effectSession(env.project, 'custom', { ...env.deps, ...deps }));
  const input = { kind: 'x.fixture.test', target: 'x-test:first-signing', payloadDigest: `sha256:${'a'.repeat(64)}`, context: {} };
  await expect(recordIntent(ledger, input)).rejects.toMatchObject({ reason: 'host-init-required' });
  expect(existsSync(join(env.ledgerDir('custom'), 'keyring.json'))).toBe(false);
  expect((await env.run(['keys', 'init', '--subsystem', 'custom'], deps)).exitCode).toBe(0);
  await recordIntent(ledger, input);
  expect(existsSync(join(env.ledgerDir('custom'), 'keyring.json'))).toBe(true);
});

it('gives the worker mismatch a next step using real config fields', async () => {
  const path = join(env.root, 'shared.key'), deps = fileProvider(path);
  writeFileSync(path, secret(), { mode: 0o600 });
  await env.run(['keys', 'init'], deps);
  writeFileSync(path, secret('b'));
  await env.run(['keys', 'init', '--subsystem', 'custom'], deps);
  const json = (await env.run(['keys', 'status', '--json'], deps)).json;
  expect(json.keys[1]).toMatchObject({ status: 'not the active key', matchesActiveKey: false });
  const text = (await env.run(['keys', 'status'], deps)).raw;
  expect(text).toContain('set effects.keyProvider.type to credential-store');
  expect(text).toContain('remove effects.keyProvider.path and effects.keyProvider.account');
  expect(text).toContain('aiwg effect keys rotate --subsystem delivery');
});

it('keeps native credential accounts distinct when only delivery is initialized', async () => {
  configure({ type: 'credential-store', service: 'effects.test' });
  await env.run(['keys', 'init']);
  const result = await env.run(['keys', 'status', '--json']);
  expect(result.json.keys[0]).toMatchObject({ status: 'missing', keyProvider: { account: 'ledger/local/example/repo/custom' } });
  expect(result.json.keys[1]).toMatchObject({ status: 'ready', keyProvider: { account: 'ledger/local/example/repo/delivery' } });
  expect(result.json.summary).toContain('only the worker check key exists');
  expect(result.exitCode).toBe(1);
  await env.deps.keyStore!('current', 'ledger/local/example/repo/custom').saveSecret(secret());
  const ready = await env.run(['keys', 'status', '--json']);
  expect(ready.json.keys[0]).toMatchObject({ status: 'ready', ledgerExists: false });
  expect((await env.run(['keys', 'status'])).raw).toContain('Initialize the ledger with aiwg effect keys init --subsystem custom before signing.');
  expect(existsSync(env.ledgerDir('custom'))).toBe(false);
  const ledger = openLedger(await effectSession(env.project, 'custom', env.deps));
  const input = { kind: 'x.fixture.test', target: 'x-test:native-first-signing', payloadDigest: `sha256:${'a'.repeat(64)}`, context: {} };
  await expect(recordIntent(ledger, input)).rejects.toMatchObject({ reason: 'host-init-required' });
  expect((await env.run(['keys', 'init', '--subsystem', 'custom'])).exitCode).toBe(0);
  await recordIntent(ledger, input);
  expect(existsSync(join(env.ledgerDir('custom'), 'keyring.json'))).toBe(true);
});

it.each(['ready', 'missing', 'worker-only', 'unreadable', 'mismatch', 'rotation', 'no-root', 'not-trusted', 'revoked', 'expired'] as const)(
  'aligns the first line and exit code for %s', async state => {
    const account = 'ledger/local/example/repo/custom';
    if (!['missing', 'worker-only'].includes(state)) {
      await env.deps.keyStore!('current', account).saveSecret(secret());
      await env.run(['keys', 'init', '--subsystem', 'custom']);
    }
    if (state === 'worker-only') await env.run(['keys', 'init']);
    if (state === 'unreadable') await env.deps.keyStore!('current', account).saveSecret('PRIVATE_KEY_CANARY');
    if (state === 'mismatch') await env.deps.keyStore!('current', account).saveSecret(secret('b'));
    if (state === 'rotation') await env.deps.keyStore!('next', account).saveSecret(secret('b'));
    if (['ready', 'not-trusted', 'revoked', 'expired'].includes(state)) {
      const root = authorizationRoot();
      if (state === 'not-trusted') root.signed.delegations = [];
      if (state === 'revoked') root.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', identityId: 'operator@example.test',
        keyId: new LedgerSigningKey(testKey('a')).keyid,
        effectiveAt: '2026-09-24T10:00:00Z', scope: root.signed.root.scope, reason: 'synthetic' });
      await installAuthorizationRoot(env.project, root, '2026-09-25T10:00:00Z');
      if (state === 'expired') env.deps.clock = () => Date.parse('2029-01-01T00:00:00Z');
    }
    const result = await env.run(['keys', 'status']);
    expect(result.exitCode).toBe(state === 'ready' ? 0 : 1);
    expect(result.raw.split('\n')[0]).toMatch(state === 'ready' ? /^This project can sign approvals/ : /^This project can't sign approvals/);
    expect(result.raw).toMatch(/^[\x00-\x7f]*$/);
    for (const flags of [[], ['--verbose'], ['--json'], ['--json', '--verbose']]) {
      const raw = (await env.run(['keys', 'status', ...flags])).raw;
      expect(raw).not.toContain(secret()); expect(raw).not.toContain('PRIVATE_KEY_CANARY');
    }
  },
);

it.each(['init', 'list', 'status'])('accepts both JSON flags for keys %s', async action => {
  await env.deps.keyStore!('current', 'ledger/local/example/repo/custom').saveSecret(secret());
  const flags = ['--subsystem', 'custom'];
  const short = await env.run(['keys', action, ...flags, '--json']);
  const long = await env.run(['keys', action, ...flags, '--format', 'json']);
  expect(short.json).not.toBeNull(); expect(long.json).not.toBeNull();
  expect(short.exitCode).toBe(long.exitCode);
  expect(short.json.schema).toBe(long.json.schema);
  if (action !== 'init') expect(short.json).toEqual(long.json);
});
