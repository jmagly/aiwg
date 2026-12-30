// Offline status coverage: real file/native provider adapters, pinned trust, and mutation canaries.
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as stores from '../../../src/auth/credential-store.js';
import { createEffectHandler } from '../../../src/cli/handlers/effect.js';
import { effectSession, openLedger } from '../../../src/effects/host.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { recordAuthorizationGrant } from '../../../src/effects/authorization-store.js';
import type { AuthorizationGrantV2 } from '../../../src/effects/authorization-grant.js';
import * as revocation from '../../../src/effects/key-revocation.js';
import * as authorizationTrust from '../../../src/effects/authorization-trust.js';
import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';
import { rotateKey } from '../../../src/effects/ledger.js';
import { authorizationRoot, installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { makeEnv, type Env } from '../cli/handlers/effect-test-helpers.js';
import { testKey } from './helpers.js';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';

const now = '2026-09-25T10:00:00.000Z';
const secret = (label = 'a') => testKey(label).export({ format: 'der', type: 'pkcs8' }).toString('base64');
const fingerprint = (label = 'a') => new LedgerSigningKey(testKey(label)).keyid;
let env: Env, restore: () => void;
beforeEach(() => { env = makeEnv(); restore = installHostRegistryUnitAccount(env.root, undefined, { allowTmpfs: true }); env.deps.clock = () => Date.parse(now); });
afterEach(() => { vi.restoreAllMocks(); restore(); rmSync(env.root, { recursive: true, force: true }); });

function adapterDeps() {
  const provider = JSON.parse(readFileSync(join(env.project, '.aiwg/aiwg.config'), 'utf8')).effects.keyProvider ?? {};
  return { env: {}, keyStore: (role: 'current' | 'next', account: string) => stores.createSecretStore({
    service: provider.service ?? 'effects.aiwg.io', account: role === 'next' ? `${account}.next` : account,
    ...(provider.type === 'file' ? { useFile: true, allowFile: true, pathname: role === 'next' ? `${resolve(env.project, provider.path)}.next` : resolve(env.project, provider.path) } : {}),
  }) };
}

function configure(provider: Record<string, string>) {
  const path = join(env.project, '.aiwg', 'aiwg.config');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.effects.keyProvider = provider;
  writeFileSync(path, JSON.stringify(config));
}

async function approval(label = 'a') {
  await env.deps.keyStore!('current', 'ledger/local/example/repo/custom').saveSecret(secret(label));
  expect((await env.run(['keys', 'init', '--subsystem', 'custom'])).exitCode).toBe(0);
}

async function trust(root = authorizationRoot()) {
  return installAuthorizationRoot(env.project, root, now);
}

const first = (raw: string) => raw.split('\n')[0];
const status = (args: string[] = []) => env.run(['keys', 'status', '--json', ...args]);

function snapshot(path: string): unknown {
  const st = statSync(path);
  return st.isDirectory() ? { path: relative(env.root, path), mode: st.mode, mtime: st.mtimeMs,
    children: readdirSync(path).sort().map(name => snapshot(join(path, name))) }
    : { path: relative(env.root, path), mode: st.mode, mtime: st.mtimeMs,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
}

describe('keys status plain answer table', () => {
  it('ready', async () => {
    await approval(); await trust();
    const result = await env.run(['keys', 'status']);
    expect(first(result.raw)).toBe('This project can sign approvals.');
    expect(result.exitCode).toBe(0);
    expect(result.raw).toContain('Approval key (custom)');
    expect(result.raw).toContain('trusted to approve standard for any repository until 2028-01-01T00:00:00Z');
    expect(result.raw).toContain('Used for:    signs approvals');
    expect(result.raw).not.toContain('Worker check key');
    expect(result.raw).not.toContain(fingerprint());
    expect((await env.run(['keys', 'status', '--verbose'])).raw).toContain(fingerprint());
    expect((await status()).json.keys[0].fingerprint).toBe(fingerprint());
  });

  it('no key', async () => {
    const result = await env.run(['keys', 'status']);
    expect(first(result.raw)).toBe("This project can't sign approvals yet: it has no approval key. Create one with: aiwg effect keys init --subsystem custom");
    expect(result.exitCode).toBe(1);
    expect(result.raw).toContain('Status:      missing');
    expect(result.raw).toContain('Trusted:     unknown: no trust file set up yet');
    expect((await status()).json.keys).toHaveLength(1);
  });

  it('only worker checks are ready', async () => {
    await env.run(['keys', 'init']);
    const result = await env.run(['keys', 'status']);
    expect(first(result.raw)).toBe("This project can't sign approvals: only the worker check key exists; approvals use a separate key. Create it with: aiwg effect keys init --subsystem custom");
    expect(result.exitCode).toBe(1);
    expect(result.raw.indexOf('Approval key (custom)')).toBeLessThan(result.raw.indexOf('Worker check key (delivery)'));
    expect(result.raw).toContain('Used for:    signs worker checks');
  });

  it('unreadable file reuses #5014', async () => {
    const path = join(env.root, 'approval.key'); configure({ type: 'file', path });
    writeFileSync(path, secret(), { mode: 0o600 });
    const store = new stores.FileSecretStore(path, true);
    vi.spyOn(store, 'loadSecret').mockRejectedValue(Object.assign(new Error(secret()), { code: 'EACCES' }));
    vi.spyOn(stores, 'createSecretStore').mockImplementation(options => options.pathname === path ? store : new stores.MemorySecretStore());
    const result = await env.run(['keys', 'status'], adapterDeps());
    expect(first(result.raw)).toBe(`This project can't sign approvals: AIWG can't read the key file at ${path}. Check that you own the file and can open its parent directories, then try again.`);
    expect(result.exitCode).toBe(1);
  });

  it('no pinned trust root', async () => {
    await approval();
    const result = await env.run(['keys', 'status']);
    expect(first(result.raw)).toBe("This project can't sign approvals: it hasn't set up which keys to trust. Set up a pinned trust root and state before approving signed roles.");
    expect(result.exitCode).toBe(1);
  });

  it('key absent from trust root', async () => {
    await approval('b'); await trust();
    const result = await env.run(['keys', 'status']);
    expect(first(result.raw)).toBe("This project can't sign approvals: its trust file doesn't allow this key to approve anything.");
    expect(result.raw).toContain("not trusted: the trust file doesn't list this key");
    expect(result.exitCode).toBe(1);
  });

  it('revoked key with date and next action', async () => {
    await approval(); const root = authorizationRoot();
    root.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', identityId: 'operator@example.test', keyId: fingerprint(), effectiveAt: '2026-09-24T10:00:00Z',
      scope: root.signed.root.scope, reason: 'synthetic' });
    await trust(root);
    const result = await env.run(['keys', 'status']);
    expect(first(result.raw)).toBe("This project can't sign approvals: this key was revoked on 2026-09-24T10:00:00Z.");
    expect(result.raw).toContain('aiwg effect keys rotate --subsystem custom');
    expect(result.exitCode).toBe(1);
    expect((await status()).json.keys[0].trust).toMatchObject({ status: 'revoked', revokedAt: '2026-09-24T10:00:00Z' });
  });
});

describe('file provider diagnostics', () => {
  it.each(['ready', 'missing', 'empty', 'malformed', 'wrong-mode', 'directory', 'symlink', 'wrong-active'] as const)('%s', async situation => {
    const path = join(env.project, 'approval.key'); configure({ type: 'file', path: './approval.key' });
    const deps = adapterDeps();
    if (situation !== 'missing') writeFileSync(path, secret(), { mode: 0o600 });
    if (situation === 'wrong-active') {
      expect((await env.run(['keys', 'init', '--subsystem', 'custom'], deps)).exitCode).toBe(0);
      writeFileSync(path, secret('b'));
    }
    if (situation === 'empty') writeFileSync(path, '');
    if (situation === 'malformed') writeFileSync(path, 'PRIVATE_KEY_CANARY malformed');
    if (situation === 'wrong-mode') chmodSync(path, 0o644);
    if (situation === 'directory') { rmSync(path); mkdirSync(path); }
    if (situation === 'symlink') { rmSync(path); symlinkSync(join(env.root, 'missing-target'), path); }
    const result = await env.run(['keys', 'status', '--json', '--subsystem', 'custom'], deps);
    const entry = result.json.keys[0];
    expect(entry.keyProvider).toMatchObject({ type: 'file', path });
    expect(entry.status).toBe(situation === 'ready' ? 'ready' : ['missing', 'empty'].includes(situation) ? 'missing'
      : situation === 'wrong-active' ? 'not the active key' : "can't read");
    if (situation === 'wrong-active') expect(entry).toMatchObject({ fingerprint: fingerprint('b'), activeFingerprint: fingerprint(), matchesActiveKey: false });
    if (['wrong-mode', 'directory', 'symlink'].includes(situation)) expect(entry.shortCause).toBe({ 'wrong-mode': 'wrong permissions', directory: 'not a regular file', symlink: 'symbolic link' }[situation]);
    if (situation === 'malformed') expect(entry.cause).toContain('not a valid Ed25519');
    expect(result.raw).not.toContain(secret()); expect(result.raw).not.toContain('PRIVATE_KEY_CANARY');
  });
});

describe.each(['macos', 'linux'] as const)('%s native provider diagnostics', platform => {
  it.each(['ready', 'missing', 'malformed', 'locked', 'wrong-active'] as const)('%s', async situation => {
    const values = new Map<string, string>();
    const commands: string[][] = [];
    configure({ type: 'credential-store', service: 'effects.test' });
    vi.spyOn(stores, 'createSecretStore').mockImplementation(options => {
      const runner: stores.CommandRunner = async (cmd, args) => {
        commands.push([cmd, ...args]);
        if (situation === 'locked') return { stdout: '', stderr: secret(), exitCode: platform === 'linux' ? 1 : 2 };
        const value = values.get(options.account);
        return { stdout: value ?? '', stderr: '', exitCode: value ? 0 : platform === 'macos' ? 44 : 1 };
      };
      return platform === 'macos' ? new stores.MacOsKeychainStore(runner, options) : new stores.LinuxSecretServiceStore(runner, options);
    });
    const deps = adapterDeps();
    const account = 'ledger/local/example/repo/custom';
    if (situation !== 'missing') values.set(account, situation === 'malformed' ? 'PRIVATE_KEY_CANARY' : secret());
    if (situation === 'wrong-active') {
      expect((await env.run(['keys', 'init', '--subsystem', 'custom'], deps)).exitCode).toBe(0);
      values.set(account, secret('b'));
    }
    commands.length = 0;
    const before = [...values];
    const result = await env.run(['keys', 'status', '--json'], deps);
    const entry = result.json.keys[0];
    expect(entry.keyProvider).toEqual({ type: 'credential-store', service: 'effects.test', account });
    expect(entry.status).toBe(situation === 'ready' ? 'ready' : situation === 'missing' ? 'missing'
      : situation === 'wrong-active' ? 'not the active key' : "can't read");
    if (situation === 'locked') {
      const text = await env.run(['keys', 'status'], deps);
      expect(first(text.raw)).toContain('system keychain (service effects.test, account ledger/local/example/repo/custom)');
      expect(text.raw).toContain("couldn't be opened");
      expect(text.raw).toContain('Unlock it');
    }
    expect([...values]).toEqual(before);
    expect(commands.every(call => call[1] === (platform === 'macos' ? 'find-generic-password' : 'lookup'))).toBe(true);
    expect(result.raw).not.toContain(secret()); expect(result.raw).not.toContain('PRIVATE_KEY_CANARY');
  });
});

describe('trust diagnostic boundaries', () => {
  it.each(['missing-state', 'expired', 'state-mismatch', 'future-state', 'invalid-root'] as const)('%s is unknown', async situation => {
    await approval(); const installed = await trust();
    if (situation === 'missing-state') rmSync(installed.stateFile);
    if (situation === 'expired') env.deps.clock = () => Date.parse('2029-01-01T00:00:00Z');
    if (situation === 'invalid-root') writeFileSync(installed.rootFile, '{bad PRIVATE_KEY_CANARY');
    if (situation === 'state-mismatch' || situation === 'future-state') {
      const state = installed.state();
      if (situation === 'state-mismatch') state.rootSha256 = '0'.repeat(64);
      else state.trustedTime = '2027-01-01T00:00:00Z';
      writeFileSync(installed.stateFile, JSON.stringify(state));
    }
    const result = await status();
    expect(result.exitCode).toBe(1);
    expect(result.json.keys[0].trust).toMatchObject({ status: 'unknown', tiers: [] });
    expect(result.json.keys[0].trust.reason).toContain(situation === 'expired' ? 'expired'
      : situation === 'missing-state' ? 'no pinned trust state' : 'recorded state');
    expect(result.raw).not.toContain('PRIVATE_KEY_CANARY');
  });

  it.each(['threshold', 'expired-delegation', 'future-delegation', 'root-only'] as const)('%s does not confer approval authority', async situation => {
    await approval(); const root = authorizationRoot(); const delegation = root.signed.delegations[0];
    if (situation === 'threshold') { delegation.keyIds.push('root'); delegation.threshold = 2; }
    if (situation === 'expired-delegation') delegation.expiresAt = '2026-09-24T00:00:00Z';
    if (situation === 'future-delegation') delegation.notBefore = '2026-10-01T00:00:00Z';
    if (situation === 'root-only') { root.signed.root.keyIds.push('operator@example.test'); root.signed.delegations = []; }
    await trust(root);
    expect((await status()).json.keys[0].trust.status).toBe('not trusted');
  });

  it('reports distinct parent and child expiries for a valid signed chain', async () => {
    await approval(); const root = authorizationRoot(['standard', 'administrative']);
    root.signed.delegations[0].expiresAt = '2027-12-01T00:00:00Z';
    const child = structuredClone(root.signed.delegations[0]); child.id = 'child'; child.parent = root.signed.delegations[0].id;
    child.expiresAt = '2027-06-01T00:00:00Z';
    root.signed.delegations.push(child); await trust(root);
    const result = (await status()).json.keys[0].trust;
    expect(result.until).toBe(child.expiresAt);
    expect(result.delegations.map((entry: { until: string }) => entry.until)).toEqual(['2027-12-01T00:00:00Z', child.expiresAt]);
  });

  it('reports all allowed tiers and the earliest parent expiry', async () => {
    await approval(); const root = authorizationRoot(['standard', 'administrative']);
    const child = structuredClone(root.signed.delegations[0]); child.id = 'child'; child.parent = root.signed.delegations[0].id;
    child.expiresAt = '2027-12-01T00:00:00Z';
    root.signed.delegations.push(child); await trust(root);
    // A signed child cannot outlive its parent. Exercise the diagnostic's
    // defensive minimum independently of that admission check.
    const diagnosticRoot = structuredClone(root);
    diagnosticRoot.signed.delegations[0].expiresAt = '2027-06-01T00:00:00Z';
    vi.spyOn(authorizationTrust, 'readPinnedAuthorizationTrust').mockResolvedValue(diagnosticRoot);
    const check = authorizationTrust.approvalDelegationFailure;
    vi.spyOn(authorizationTrust, 'approvalDelegationFailure').mockImplementation((_root, ...args) => check(root, ...args));
    const result = (await status()).json.keys[0].trust;
    expect(result).toMatchObject({ status: 'trusted', tiers: ['administrative', 'standard'], until: '2027-06-01T00:00:00Z' });
    expect(result.delegations).toHaveLength(2);
    expect(result.delegations[1]).toMatchObject({ delegationRef: 'child', until: '2027-06-01T00:00:00Z' });
  });
});

describe('repository approval authority matches signing', () => {
  async function delegated() {
    // The effects project identifies the ledger; authorization targets a repository.
    const configPath = join(env.project, '.aiwg', 'aiwg.config');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.effects.project = 'aiwg';
    writeFileSync(configPath, JSON.stringify(config));
    await env.deps.keyStore!('current', 'ledger/local/aiwg/custom').saveSecret(secret());
    expect((await env.run(['keys', 'init', '--subsystem', 'custom'])).exitCode).toBe(0);
    const root = authorizationRoot();
    root.signed.delegations[0].authorizationScope!.repos = ['roctinam/aiwg'];
    // Artifact scope is not part of the grant-signing decision.
    root.signed.delegations[0].scope = { assetTypes: ['unrelated'], namespaces: ['different/project'], channels: ['unrelated'] };
    return root;
  }

  it('trusts repository delegation independently of effects project and artifact scope', async () => {
    await trust(await delegated());
    expect((await status()).exitCode).toBe(0);
    const allowed = await status(['--repo', 'roctinam/aiwg']);
    expect(allowed.exitCode).toBe(0);
    expect(allowed.json.keys[0].trust.delegations).toEqual([{
      delegationRef: 'operator-standard', tiers: ['standard'], repos: ['roctinam/aiwg'],
      categories: ['*'], environments: ['*'], resources: ['*'], until: '2028-01-01T00:00:00Z',
    }]);
    expect((await env.run(['keys', 'status'])).raw).toContain('trusted to approve standard for roctinam/aiwg until');
    const denied = await status(['--repo', 'other/repo']);
    expect(denied.exitCode).toBe(1);
    expect(denied.json.keys[0].trust.status).toBe('not trusted');
    expect(denied.json.summary).toContain('for other/repo');
  });

  it('agrees with the existing signing path for an allowed and refused repository', async () => {
    await trust(await delegated());
    const ledger = openLedger(await effectSession(env.project, 'custom', env.deps));
    for (const repo of ['roctinam/aiwg', 'other/repo']) {
      const grant: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2',
        grantId: repo === 'roctinam/aiwg' ? 'allowed' : 'refused', tier: 'standard', keyId: fingerprint(),
        signer: { keyId: fingerprint(), principal: 'operator@example.test' }, delegationRef: 'operator-standard',
        expiresAt: '2026-09-26T10:00:00Z',
      };
      grant.scope.targets = [`repo:${repo}`];
      const diagnostic = await status(['--repo', repo]);
      if (repo === 'roctinam/aiwg') {
        expect(diagnostic.exitCode).toBe(0);
        await expect(recordAuthorizationGrant(ledger, grant)).resolves.toBeDefined();
      } else {
        expect(diagnostic.exitCode).toBe(1);
        await expect(recordAuthorizationGrant(ledger, grant)).rejects.toThrow('scope-does-not-cover-standard');
      }
    }
  });

  it('reports dimensions and expiry separately for each usable delegation', async () => {
    await approval(); const root = authorizationRoot(['standard', 'administrative']);
    const first = root.signed.delegations[0];
    first.authorizationScope = { tiers: ['standard'], repos: ['one/repo', 'two/repo', 'three/repo', 'four/repo', 'five/repo'],
      categories: ['role.change'], environments: ['development'], resources: ['role:*'] };
    const second = structuredClone(first); second.id = 'admin'; second.expiresAt = '2027-02-01T00:00:00Z';
    second.authorizationScope = { ...first.authorizationScope, tiers: ['administrative'], repos: ['admin/*'], environments: ['staging'] };
    root.signed.delegations.push(second); await trust(root);
    const result = await status();
    expect(result.json.keys[0].trust.delegations).toEqual([
      { ...first.authorizationScope, delegationRef: first.id, until: first.expiresAt },
      { ...second.authorizationScope, delegationRef: second.id, until: second.expiresAt },
    ]);
    const text = (await env.run(['keys', 'status'])).raw;
    expect(text).toContain('for one/repo, two/repo, three/repo and 2 more until');
    expect(text).toContain('categories: role.change; environments: development');
    expect(text).toContain('trusted to approve administrative for admin/* until 2027-02-01');
    expect((await status(['--repo', 'admin/repo'])).json.keys[0].trust.tiers).toEqual(['administrative']);
  });

  it.each(['2026-09-24T10:00:00Z', '2026-09-26T10:00:00Z'])('uses effectKeyRevokedAt for repository revocation effective %s', async effectiveAt => {
    const root = await delegated();
    root.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', keyId: fingerprint(),
      identityId: 'operator@example.test', effectiveAt, compromisedFrom: '2026-09-24T09:00:00Z',
      compromisedUntil: '2026-09-24T10:00:00Z', reason: 'synthetic',
      scope: { assetTypes: ['authorization-grant'], namespaces: ['roctinam/aiwg'], channels: ['standard'] } });
    await trust(root);
    const expected = revocation.effectKeyRevokedAt(root.signed.revocations[0], now, now);
    const check = vi.spyOn(revocation, 'effectKeyRevokedAt');
    const result = await status(['--repo', 'roctinam/aiwg']);
    expect(check).toHaveBeenCalledWith(root.signed.revocations[0], now, now);
    expect(result.json.keys[0].trust.status).toBe(expected ? 'revoked' : 'trusted');
    expect((await status()).json.keys[0].trust.status).toBe(expected ? 'revoked' : 'trusted');
  });

  it('uses the shared break-glass signer class rule', async () => {
    await approval(); const root = authorizationRoot(['standard', 'break-glass']);
    root.signed.delegations[0].authorizationScope!.tiers = ['break-glass'];
    // Ordinary authority on an alias of this key excludes emergency signing.
    root.signed.root.keyIds.push('operator@example.test');
    await trust(root);
    expect((await status()).json.keys[0].trust.status).toBe('not trusted');
  });

  it.each([['--repo', 'bad'], ['--repo', '*'], ['--repo', 'owner/name/extra'], ['--repo', ''], ['--repo']])('rejects invalid repository options %j', async (...args) => {
    expect((await status(args)).exitCode).toBe(2);
  });

  it('rejects --repo on other key actions', async () => {
    expect((await env.run(['keys', 'list', '--repo', 'owner/name'])).exitCode).toBe(2);
  });
});

describe('rotation, selection and compatibility', () => {
  it.each(['invalid-keyring', 'wrong-current', 'malformed-stage'] as const)('preserves the cause when rotation cannot complete: %s', async situation => {
    await approval();
    const account = 'ledger/local/example/repo/custom';
    await env.deps.keyStore!('next', account).saveSecret(situation === 'malformed-stage' ? 'PRIVATE_KEY_CANARY' : secret('b'));
    if (situation === 'invalid-keyring') writeFileSync(join(env.ledgerDir('custom'), 'keyring.json'), '{bad');
    if (situation === 'wrong-current') await env.deps.keyStore!('current', account).saveSecret(secret('c'));
    const result = await status();
    expect(result.exitCode).toBe(1);
    expect(result.json.keys[0].status).toBe(situation === 'wrong-current' ? 'not the active key' : "can't read");
    expect(result.json.keys[0].rotation.finishCommand).toBeUndefined();
    expect(result.raw).not.toContain('PRIVATE_KEY_CANARY');
  });

  it.each(['staged', 'committed'] as const)('detects a %s rotation and names a working completion command', async phase => {
    await approval();
    env.deps.clock = () => Date.parse(now) + 1000;
    const session = await effectSession(env.project, 'custom', env.deps);
    await env.deps.keyStore!('next', session.account).saveSecret(secret('b'));
    if (phase === 'committed') await rotateKey(openLedger(session), staticKeyProvider(secret('b')));
    const before = snapshot(env.root);
    const result = await status();
    const entry = result.json.keys[0];
    expect(result.exitCode).toBe(1);
    expect(entry.status).toBe('rotation not finished');
    expect(entry.rotation).toMatchObject({ staged: true, fingerprint: fingerprint('b'), finishCommand: 'aiwg effect keys rotate --subsystem custom' });
    expect((await env.run(['keys', 'status'])).raw).toContain('Finish it with: aiwg effect keys rotate --subsystem custom');
    expect(snapshot(env.root)).toEqual(before);
    const finished = await env.run(['keys', 'rotate', '--subsystem', 'custom']);
    expect(finished.exitCode).toBe(0);
    if (phase === 'committed') expect(finished.json.recovered).toBe(true);
    expect((await status()).json.keys[0].status).toBe('ready');
  });

  it('filters other ledgers while preserving the approval answer', async () => {
    await env.run(['keys', 'init', '--subsystem', 'job']);
    await env.run(['keys', 'init', '--subsystem', 'review']);
    expect((await status()).json.keys.map((entry: any) => entry.subsystem)).toEqual(['custom', 'review', 'job']);
    expect((await status(['--subsystem', 'job'])).json.keys.map((entry: any) => entry.subsystem)).toEqual(['custom', 'job']);
    expect((await status(['--subsystem', 'custom'])).json.keys.map((entry: any) => entry.subsystem)).toEqual(['custom']);
  });

  it('keeps keys list JSON unchanged', async () => {
    await approval();
    const before = await env.run(['keys', 'list', '--subsystem', 'custom']);
    await status();
    expect((await env.run(['keys', 'list', '--subsystem', 'custom'])).raw).toBe(before.raw);
    expect(Object.keys(before.json).sort()).toEqual(['action', 'activeKeyid', 'exitCode', 'initialized', 'keyProvider', 'keys', 'rotations', 'schema', 'scope']);
    expect(before.json.schema).toBe('aiwg.effect.keys.v1');
  });

  it('documents the status options and exit codes in keys help', async () => {
    const result = await env.run(['keys', '--help']);
    expect(result.raw).toContain('keys status --workspace ABS [--format text|json]');
    expect(result.raw).toContain('Exit 0 means signed roles can be approved end to end; every other state exits non-zero with its reason.');
    expect(result.raw).toContain('no private key is loaded');
  });
});

describe('read only and secret suppression', () => {
  it.each(['missing', 'ready', 'malformed', 'store-error'] as const)('changes no files, records or credential entries: %s', async situation => {
    if (situation === 'ready') { await approval(); await trust(); }
    const account = 'ledger/local/example/repo/custom';
    // Precreate the fixture entries so a lazy test factory is not mistaken for a store mutation.
    for (const subsystem of ['custom', 'delivery', 'job', 'review']) for (const role of ['current', 'next'] as const) {
      env.deps.keyStore!(role, `ledger/local/example/repo/${subsystem}`);
    }
    if (situation === 'malformed') await env.deps.keyStore!('current', account).saveSecret('PRIVATE_KEY_CANARY');
    if (situation === 'store-error') vi.spyOn(env.deps.keyStore!('current', account), 'loadSecret').mockRejectedValue(new Error(secret()));
    const values = await Promise.all([...env.stores.values()].map(s => s.loadSecret().catch(() => 'unreadable')));
    for (const store of env.stores.values()) {
      vi.spyOn(store, 'saveSecret').mockImplementation(async () => { throw new Error('status tried to save'); });
      vi.spyOn(store, 'deleteSecret').mockImplementation(async () => { throw new Error('status tried to delete'); });
    }
    const signing = vi.spyOn(LedgerSigningKey.prototype, 'signPae').mockImplementation(() => { throw new Error('status tried to sign'); });
    const before = snapshot(env.root);
    for (const args of [[], ['--json'], ['--verbose'], ['--format', 'text'], ['--format', 'json']]) {
      const result = await env.run(['keys', 'status', ...args]);
      expect(result.raw).not.toContain(secret()); expect(result.raw).not.toContain('PRIVATE_KEY_CANARY');
      expect(result.exitCode).toBe(situation === 'ready' ? 0 : 1);
    }
    expect(snapshot(env.root)).toEqual(before);
    expect(signing).not.toHaveBeenCalled();
    for (const store of env.stores.values()) {
      expect(store.saveSecret).not.toHaveBeenCalled(); expect(store.deleteSecret).not.toHaveBeenCalled();
    }
    expect(await Promise.all([...env.stores.values()].map(s => s.loadSecret().catch(() => 'unreadable')))).toEqual(values);
  });

  it('does not create missing file keys or their staged files', async () => {
    const path = join(env.project, 'keys', 'approval.key'); configure({ type: 'file', path });
    const before = snapshot(env.root);
    await env.run(['keys', 'status', '--json'], adapterDeps());
    expect(snapshot(env.root)).toEqual(before);
  });

  it('uses a safe error when the external artifact root is unavailable', async () => {
    rmSync(env.artifacts, { recursive: true });
    const before = snapshot(env.root);
    const result = await status();
    expect(result.exitCode).toBe(7);
    expect(result.json.error.code).toBe('artifact-root-unavailable');
    expect(snapshot(env.root)).toEqual(before);
  });
});

describe('keys init with an unreachable keychain (#5037)', () => {
  it('refuses and never stores a new key when secret-tool cannot connect', async () => {
    const commands: string[][] = [];
    configure({ type: 'credential-store', service: 'effects.test' });
    vi.spyOn(stores, 'createSecretStore').mockImplementation(options => new stores.LinuxSecretServiceStore(async (cmd, args) => {
      commands.push([cmd, ...args]);
      return { stdout: '', stderr: 'Could not connect: No such file or directory', exitCode: 1 };
    }, options));
    const result = await env.run(['keys', 'init', '--subsystem', 'custom'], adapterDeps());
    expect(result.exitCode).not.toBe(0);
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.every(call => call[1] === 'lookup')).toBe(true);
  });

  it('still treats a silent exit 1 as a missing entry', async () => {
    const run = vi.fn<stores.CommandRunner>().mockResolvedValue({ stdout: '', stderr: '', exitCode: 1 });
    await expect(new stores.LinuxSecretServiceStore(run).loadSecret()).resolves.toBeNull();
    run.mockResolvedValue({ stdout: '', stderr: 'Could not connect', exitCode: 1 });
    await expect(new stores.LinuxSecretServiceStore(run).loadSecret()).rejects.toThrow(/read failed/);
  });
});
