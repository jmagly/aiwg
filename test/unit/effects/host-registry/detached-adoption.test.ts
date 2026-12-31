import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import * as fs from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { approvalStatePath, canonicalApprovalBytes, consumeHumanApproval } from '../../../../src/effects/detached-human-approval.js';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { accountPaths } from '../../../../src/effects/host-registry/files.mjs';
import { LedgerSigningKey } from '../../../../src/effects/keys.js';
import { bootstrapTrustRoot, sha256 } from '../../../../src/security/artifact-trust.js';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { authorizationRoot, signedRoot } from '../../../fixtures/effects/authorization-trust.js';
import { testKey } from '../helpers.js';

let home: string, workspace: string, keyPath: string, input: string[], restore: () => void;
let human: KeyObject, anchor: { path: string; uid: number };
const routine = testKey('a');
const pub = (key: KeyObject) => Buffer.from(new LedgerSigningKey(key).publicKey, 'base64');
const write = (path: string, bytes: string | Buffer) => fs.writeFileSync(path, bytes, { mode: 0o600 });
function policy(overrides = {}, key = human) {
  const row = { keyId: sha256(pub(key)), publicKeyPem: '-----BEGIN PUBLIC KEY-----\n' + pub(key).toString('base64') + '\n-----END PUBLIC KEY-----\n',
    revoked: false, purposes: ['effect.keys.adopt'], ...overrides };
  write(anchor.path, JSON.stringify({ schema: 'aiwg.human-approvers.v1', approvers: [row] }));
}
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'detached-'));
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  workspace = join(home, 'project');
  fs.mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 });
  keyPath = join(home, 'routine');
  write(keyPath, routine.export({ type: 'pkcs8', format: 'der' }).toString('base64'));
  write(keyPath + '.pub', pub(routine));
  const config = JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path: keyPath } } });
  write(join(workspace, '.aiwg/aiwg.config'), config);
  input = ['--plan', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--expected-config-digest',
    'sha256:' + sha256(Buffer.from(config)), '--expected-registry-digest', 'absent', '--trust', 'none',
    '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
    '--subsystem', 'custom', '--id', 'legacy-custom', '--kind', 'file', '--path', keyPath, '--public-key-file', keyPath + '.pub'];
  human = generateKeyPairSync('ed25519').privateKey;
  anchor = { path: join(home, 'approvers.json'), uid: process.getuid!() };
  policy();
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllEnvs(); restore();
  fs.rmSync(home, { recursive: true, force: true });
});
async function run(args: string[]) {
  return (await registryKeysCommand({ args: ['keys', 'adopt', ...args], cwd: workspace } as any, {}, {
    approvalAnchor: anchor, confirm: async () => { throw new Error('Unexpected terminal'); },
  }))!;
}
function save(plan: any, key = human) {
  const bytes = canonicalApprovalBytes(plan);
  write(join(home, 'plan'), Buffer.concat([bytes, Buffer.from('\n')]));
  const signature = sign(null, bytes, key).toString('base64');
  write(join(home, 'sig'), ' ' + signature + '\n');
  return signature;
}
async function review() {
  const result = await run(input);
  expect(result.exitCode, result.message).toBe(0);
  const plan = JSON.parse(result.message!);
  expect(canonicalApprovalBytes(plan).toString()).toBe(result.message);
  save(plan);
  return plan;
}
const apply = (...extra: string[]) => run(['--apply-plan', join(home, 'plan'), '--approval', join(home, 'sig'), ...extra]);
function existing() {
  const root = signedRoot(authorizationRoot()), pin = sha256(root);
  const path = join(workspace, '.aiwg/security/artifact-trust-root.json');
  const state = join(workspace, '.aiwg/security/artifact-trust-state.json');
  write(path, root);
  write(state, JSON.stringify(bootstrapTrustRoot(root, pin, new Date().toISOString()).state));
  input.splice(input.indexOf('none'), 1, 'existing', '--trust-root', path, '--trust-state', state,
    '--expected-root-version', '1', '--expected-root-sha256', pin);
  return path;
}

it('canonicalizes nested keys by code unit, preserving arrays and refusing lossy values', () => {
  expect(canonicalApprovalBytes([{ z: [2, 1], 2: 'é', 11: true, A: null }]).toString()).toBe('[{"11":true,"2":"é","A":null,"z":[2,1]}]');
  for (const value of [undefined, NaN, Infinity, BigInt(1), new Date(), new Array(2), Symbol(), () => 1]) {
    expect(() => canonicalApprovalBytes({ value })).toThrow('APPROVAL_NON_JSON');
  }
});
it('previews without a private source and adopts once without a terminal, ledger or roles', async () => {
  fs.renameSync(keyPath, keyPath + '.held');
  const plan = await review();
  expect(fs.existsSync(join(home, '.config'))).toBe(false);
  fs.renameSync(keyPath + '.held', keyPath);
  const results = await Promise.all([apply(), apply()]);
  expect(results.filter(r => r.exitCode === 0), results.map(r => r.message).join('\n')).toHaveLength(1);
  const claim = approvalStatePath(plan.nonce);
  expect(fs.statSync(dirname(claim)).mode & 0o777).toBe(0o700);
  expect(fs.statSync(claim).mode & 0o777).toBe(0o600);
  expect(JSON.parse(fs.readFileSync(accountPaths().registry, 'utf8')).revision).toBe(1);
  expect(fs.existsSync(join(workspace, '.aiwg/effects'))).toBe(false);
  expect((await apply()).exitCode).not.toBe(0);
});
it('accepts the documented OpenSSL signature on canonical UTF-8 bytes', async () => {
  const bytes = canonicalApprovalBytes(await review());
  const pem = join(home, 'disposable.pem'), path = join(home, 'bytes');
  write(pem, human.export({ format: 'pem', type: 'pkcs8' }));
  write(path, bytes);
  const raw = execFileSync('openssl', ['pkeyutl', '-sign', '-rawin', '-inkey', pem, '-in', path], { timeout: 5000 });
  write(join(home, 'sig'), raw.toString('base64'));
  const result = await apply();
  expect(result.exitCode, result.message).toBe(0);
});
it('rechecks revocation inside the final locked publication window', async () => {
  const plan = await review();
  const paths = accountPaths();
  const rename = vi.spyOn(runtime.fs, 'renameSync').mockImplementation((a, b) => {
    fs.renameSync(String(a), String(b));
    if (String(b) === join(plan.details.writes.snapshots, 'transaction.json')) policy({ revoked: true });
  });
  const result = await apply();
  rename.mockRestore();
  expect(result.message).toContain('HUMAN_APPROVER_REQUIRED');
  expect(fs.existsSync(paths.registry)).toBe(false);
  expect(fs.existsSync(paths.journal)).toBe(false);
  expect(fs.existsSync(approvalStatePath(plan.nonce))).toBe(true);
});
it('refuses changed config, malformed signatures and writable policy ancestors', async () => {
  const plan = await review();
  write(join(home, 'sig'), save(plan) + '!');
  expect((await apply()).message).toContain('INVALID_HUMAN_SIGNATURE');
  save(plan);
  const dir = join(home, 'policy');
  fs.mkdirSync(dir);
  const old = anchor.path;
  anchor.path = join(dir, 'policy.json');
  fs.renameSync(old, anchor.path);
  fs.chmodSync(dir, 0o777);
  expect((await apply()).exitCode).not.toBe(0);
  fs.chmodSync(dir, 0o700);
  fs.appendFileSync(join(workspace, '.aiwg/aiwg.config'), ' ');
  expect((await apply()).message).toContain('CONFIG_PREIMAGE_CONFLICT');
  expect(fs.existsSync(approvalStatePath(plan.nonce))).toBe(false);
});
it('rejects a spent nonce even before registry publication', async () => {
  const plan = await review();
  consumeHumanApproval(plan, save(plan), plan.purpose, plan.project, anchor);
  expect((await apply()).message).toContain('HUMAN_APPROVAL_ALREADY_USED');
  expect(fs.existsSync(accountPaths().registry)).toBe(false);
});
async function interrupt() {
  const plan = await review();
  const paths = accountPaths();
  const rename = vi.spyOn(runtime.fs, 'renameSync').mockImplementation((a, b) => {
    if (b === paths.registry) throw new Error('INTERRUPTED');
    fs.renameSync(String(a), String(b));
  });
  expect((await apply()).message).toContain('INTERRUPTED');
  rename.mockRestore();
  expect(JSON.parse(fs.readFileSync(paths.journal, 'utf8')).id).toBe('tx-' + plan.nonce);
  return paths;
}
it('refuses new trust history during recovery of a no-trust adoption', async () => {
  const paths = await interrupt();
  const archive = join(workspace, '.aiwg/security/trust-archive');
  fs.mkdirSync(archive);
  write(join(archive, 'retained'), 'history');
  expect((await apply('--retry')).message).toContain('TRUST_NONE_RETAINED_HISTORY');
  expect(fs.existsSync(paths.registry)).toBe(false);
  expect(fs.existsSync(paths.journal)).toBe(true);
});
it('resumes a pinned clean pair from the exact pending journal without duplicate publication', async () => {
  existing();
  const paths = await interrupt();
  policy({ revoked: true });
  expect((await apply('--retry')).exitCode).not.toBe(0);
  policy();
  const result = await apply('--retry');
  expect(result.exitCode, result.message).toBe(0);
  const inode = fs.statSync(paths.registry).ino;
  expect((await apply('--retry')).exitCode).toBe(0);
  expect(fs.statSync(paths.registry).ino).toBe(inode);
  expect(fs.existsSync(paths.journal)).toBe(false);
});
it('requires known identities, a separate approver and a clean independently pinned pair', async () => {
  expect((await run([...input.slice(0, -2), '--confirm-loaded-key'])).exitCode).not.toBe(0);
  expect((await run([...input, '--repair-state'])).exitCode).not.toBe(0);
  policy({}, routine);
  expect((await run(input)).message).toContain('INDEPENDENT_HUMAN_APPROVER_REQUIRED');
  policy();
  const path = existing();
  await review();
  write(path, Buffer.from('invalid'));
  expect((await apply()).exitCode).not.toBe(0);
});
it('refuses wrong signatures, scope, time, signed drift and policy changes', async () => {
  const plan = await review();
  save(plan, routine);
  expect((await apply()).message).toContain('INVALID_HUMAN_SIGNATURE');
  for (const change of [{ purpose: 'effect.decision.record' }, { host: 'elsewhere' }, { account: {} }, { project: 'other' },
    { expiresAt: plan.issuedAt }, { details: { ...plan.details, providers: [] } }]) {
    save({ ...plan, ...change });
    expect((await apply()).exitCode).not.toBe(0);
  }
  save(plan);
  for (const change of [{ revoked: true }, { purposes: ['effect.decision.record'] }, { keyId: '0'.repeat(64) }]) {
    policy(change);
    expect((await apply()).exitCode).not.toBe(0);
  }
  expect(fs.existsSync(approvalStatePath(plan.nonce))).toBe(false);
});
it('rejects unsafe policy paths, key permissions, source drift and redirected state', async () => {
  const plan = await review();
  fs.chmodSync(anchor.path, 0o666);
  expect((await apply()).exitCode).not.toBe(0);
  fs.chmodSync(anchor.path, 0o600);
  fs.renameSync(anchor.path, anchor.path + '.real');
  fs.symlinkSync(anchor.path + '.real', anchor.path);
  expect((await apply()).exitCode).not.toBe(0);
  fs.renameSync(anchor.path + '.real', anchor.path);
  fs.chmodSync(keyPath, 0o644);
  expect((await apply()).exitCode).not.toBe(0);
  fs.chmodSync(keyPath, 0o600);
  write(keyPath, human.export({ type: 'pkcs8', format: 'der' }).toString('base64'));
  expect((await apply()).message).toContain('ADOPT_LOADED_KEY_MISMATCH');
  write(keyPath, routine.export({ type: 'pkcs8', format: 'der' }).toString('base64'));
  fs.symlinkSync(workspace, dirname(approvalStatePath(plan.nonce)));
  expect((await apply()).exitCode).not.toBe(0);
  expect(fs.existsSync(accountPaths().registry)).toBe(false);
});
it('denies workers and alternate trust or interactive overrides before consumption', async () => {
  const plan = await review();
  for (const name of ['AIWG_ROLE_BOUNDARY', 'AIWG_WORKER_INVOCATION_ID', 'AIWG_CONFINED']) {
    vi.stubEnv(name, '1');
    expect((await apply()).exitCode).not.toBe(0);
    vi.stubEnv(name, undefined);
  }
  expect((await apply('--interactive')).exitCode).not.toBe(0);
  expect((await apply('--approver-key-id', plan.approverKeyId)).exitCode).not.toBe(0);
  expect((await apply('--trust-path', anchor.path)).exitCode).not.toBe(0);
  expect(fs.existsSync(approvalStatePath(plan.nonce))).toBe(false);
});
