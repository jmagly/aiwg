import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import * as fs from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { approvalStatePath, canonicalApprovalBytes, consumeHumanApproval, consumeDecisionApproval, createAdoptionApproval, createHumanApproval } from '../../../../src/effects/detached-human-approval.js';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { registryStatus } from '../../../../src/effects/host-registry/status.js';
import { accountPaths, digest } from '../../../../src/effects/host-registry/files.mjs';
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
function policy(overrides = {}, key = human, hostId: unknown = 'a'.repeat(64)) {
  const row = { keyId: sha256(pub(key)), publicKeyPem: '-----BEGIN PUBLIC KEY-----\n' + pub(key).toString('base64') + '\n-----END PUBLIC KEY-----\n',
    revoked: false, purposes: ['effect.keys.adopt'], ...overrides };
  write(anchor.path, JSON.stringify({ schema: 'aiwg.human-approvers.v1', hostId, approvers: [row] }));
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
function existing(expiresAt?: string) {
  const candidate = authorizationRoot();
  if (expiresAt) candidate.signed.expiresAt = candidate.signed.delegations[0].expiresAt = expiresAt;
  const root = signedRoot(candidate), pin = sha256(root);
  const path = join(workspace, '.aiwg/security/artifact-trust-root.json');
  const state = join(workspace, '.aiwg/security/artifact-trust-state.json');
  write(path, root);
  write(state, JSON.stringify(bootstrapTrustRoot(root, pin, new Date().toISOString()).state));
  input.splice(input.indexOf('none'), 1, 'existing', '--trust-root', path, '--trust-state', state,
    '--expected-root-version', '1', '--expected-root-sha256', pin);
  return path;
}

it('shares one policy and replay directory without exchanging adoption and decision proofs', async () => {
  anchor.path = join(home, 'human-approvers.json');
  const purpose = 'effect.decision.record';
  const test = { root: home };
  policy({ purposes: ['effect.keys.adopt', purpose] });
  const adoption = await review();
  const decision = createHumanApproval(purpose, workspace, {}, Date.now(), undefined, test);
  expect(adoption).toMatchObject({ account: { uid: process.getuid!(), homedir: home }, project: adoption.details.project.id });
  expect(decision).toMatchObject({ account: process.getuid!(), project: workspace });
  expect(decision.hostId).toBe(adoption.hostId);
  expect(decision.approverKeyId).toBe(adoption.approverKeyId);
  const signature = sign(null, canonicalApprovalBytes(decision), human).toString('base64');
  const publish = vi.fn(async () => {});
  const record = (plan: typeof decision, proof: string) => consumeDecisionApproval({
    plan, signature: proof, purpose, project: workspace, test, now: Date.now, prepare: async () => [], publish,
  });
  await expect(record(adoption, save(adoption))).rejects.toThrow(/approval-binding/);
  save(decision);
  expect((await apply()).exitCode).not.toBe(0);
  expect(publish).not.toHaveBeenCalled();
  await record(decision, signature);
  save(adoption);
  expect((await apply()).exitCode).toBe(0);
  const claim = approvalStatePath(adoption.nonce);
  expect(fs.existsSync(claim)).toBe(true);
  expect(fs.existsSync(join(dirname(claim), decision.nonce + '.json'))).toBe(true);
  await expect(record(decision, signature)).rejects.toThrow(/approval-replay/);
  expect(publish).toHaveBeenCalledTimes(1);
});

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
it('accepts the shared administrator policy with both purposes and public read access', async () => {
  policy({ purposes: ['effect.decision.record', 'effect.keys.adopt'] });
  fs.chmodSync(anchor.path, 0o644);
  await review();
  const result = await apply();
  expect(result.exitCode, result.message).toBe(0);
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
  consumeHumanApproval(plan, save(plan), plan.purpose, plan.project, workspace, anchor);
  expect((await apply()).message).toContain('HUMAN_APPROVAL_ALREADY_USED');
  expect(fs.existsSync(accountPaths().registry)).toBe(false);
});
async function interrupt(committed = false) {
  const plan = await review();
  const paths = accountPaths();
  const rename = vi.spyOn(runtime.fs, 'renameSync').mockImplementation((a, b) => {
    if (b === paths.registry && !committed) throw new Error('INTERRUPTED');
    fs.renameSync(String(a), String(b));
    if (b === paths.registry) throw new Error('INTERRUPTED');
  });
  expect((await apply()).message).toContain('INTERRUPTED');
  rename.mockRestore();
  expect(JSON.parse(fs.readFileSync(paths.journal, 'utf8')).id).toBe('tx-' + plan.nonce);
  return paths;
}
it('recovers multiple active subsystems in signed order and reports detached retry instructions', async () => {
  input.splice(input.indexOf('--dormant'), 1, '--id', 'legacy-review', '--kind', 'file',
    '--path', keyPath, '--public-key-file', keyPath + '.pub');
  const paths = await interrupt();
  const status = await registryStatus(workspace);
  expect(status.pendingTransaction?.resumeArgv).toEqual(['aiwg', 'effect', 'keys', 'adopt',
    '--apply-plan', 'PLAN', '--approval', 'SIGNATURE', '--retry']);
  expect(status.reasonDetail).toContain('--restore-previous');
  const result = await apply('--retry');
  expect(result.exitCode, result.message).toBe(0);
  expect(Object.keys(JSON.parse(fs.readFileSync(paths.registry, 'utf8')).projects[0].routine).sort()).toEqual(['custom', 'review']);
  expect(fs.existsSync(paths.journal)).toBe(false);
});

function configure(path: string, project = 'fixture') {
  const config = JSON.stringify({ effects: { tenant: 'local', project, keyProvider: { type: 'file', path } } });
  write(join(workspace, '.aiwg/aiwg.config'), config);
  input[input.indexOf('--expected-config-digest') + 1] = digest(Buffer.from(config));
  input[input.indexOf('--path') + 1] = path;
  input[input.indexOf('--project') + 1] = project;
}

it('rejects another registered project’s routine key as the human approver', async () => {
  await review();
  expect((await apply()).exitCode).toBe(0);
  workspace = join(home, 'second');
  fs.mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 });
  input[input.indexOf('--workspace') + 1] = workspace;
  input[input.indexOf('absent')] = digest(fs.readFileSync(accountPaths().registry));
  input[input.indexOf('legacy-custom')] = 'second-custom';
  configure(join(home, 'second-key'), 'second');
  write(keyPath + '.pub', pub(testKey('b')));
  policy({}, routine);
  expect((await run(input)).message).toContain('INDEPENDENT_HUMAN_APPROVER_REQUIRED');
});

it('rejects key paths equal to host authority directories at plan time', async () => {
  for (const path of [accountPaths().security, join(home, '.config/aiwg/human-approval-state')]) {
    configure(path);
    expect((await run(input)).message).toContain('EXTERNAL_SIGNING_KEY_REQUIRED');
  }
});

it('clears inherited setgid on newly created approval state', async () => {
  const plan = await review(), parent = dirname(approvalStatePath(plan.nonce));
  fs.mkdirSync(dirname(parent), { recursive: true, mode: 0o700 });
  fs.chmodSync(dirname(parent), 0o2700);
  consumeHumanApproval(plan, save(plan), plan.purpose, plan.project, workspace, anchor);
  expect(fs.statSync(parent).mode & 0o7777).toBe(0o700);
});

it('normalizes malformed PEM errors and rejects policy replacement during a pinned read', async () => {
  policy({ publicKeyPem: '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----' });
  expect((await run(input)).message).toContain('INVALID_HUMAN_APPROVERS');
  policy();
  const ino = fs.statSync(anchor.path).ino;
  vi.spyOn(runtime.fs, 'readSync').mockImplementation((fd, ...args) => {
    const n = fs.readSync(fd, ...args);
    if (n && fs.fstatSync(fd).ino === ino) {
      fs.renameSync(anchor.path, anchor.path + '.old');
      policy();
    }
    return n;
  });
  expect((await run(input)).message).toContain('REGISTRY_PATH_CHANGED');
});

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
  for (const name of ['AIWG_ROLE_BOUNDARY', 'AIWG_WORKER_INVOCATION_ID', 'AIWG_CONFINED', 'AIWG_WORKER_GROUP', 'AIWG_WORKER_WORKSPACE', 'AIWG_WORKER',
    'AIWG_RALPH_WORKER', 'AIWG_RALPH_WORKER_ID', 'AIWG_CONFINED_CONDUCTOR']) {
    vi.stubEnv(name, '1');
    expect(() => createAdoptionApproval(plan.purpose, plan.project, plan.details, plan.approverKeyId, anchor)).toThrow();
    const denied = await run(input);
    expect(denied.exitCode, name).not.toBe(0);
    expect(denied.message).not.toMatch(/hostId|approverKeyId|homedir|registryBefore|human-approval-state/);
    if (name === 'AIWG_ROLE_BOUNDARY') expect(denied.message).toContain('OPERATOR_ACTION_REQUIRED');
    expect((await apply()).exitCode).not.toBe(0);
    vi.stubEnv(name, undefined);
  }
  expect((await apply('--interactive')).exitCode).not.toBe(0);
  expect((await apply('--approver-key-id', plan.approverKeyId)).exitCode).not.toBe(0);
  expect((await apply('--trust-path', anchor.path)).exitCode).not.toBe(0);
  expect(fs.existsSync(approvalStatePath(plan.nonce))).toBe(false);
});

it('requires a provisioned hostId and rejects the same hostname with a different hostId', async () => {
  const plan = await review();
  expect(plan.hostId).toBe('a'.repeat(64));
  const legacy = { ...plan };
  delete legacy.hostId;
  save(legacy);
  expect((await apply()).message).toContain('APPROVAL_SCOPE_MISMATCH');
  save(plan);
  for (const invalid of [null, '', '  ', 123, 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64)]) {
    save({ ...plan, hostId: invalid });
    expect((await apply()).message).toContain('APPROVAL_SCOPE_MISMATCH');
    policy({}, human, invalid);
    expect((await run(input)).message).toContain('INVALID_HUMAN_APPROVERS');
  }
  save(plan);
  const missing = JSON.parse(fs.readFileSync(anchor.path, 'utf8'));
  delete missing.hostId;
  write(anchor.path, JSON.stringify(missing));
  expect((await apply()).message).toContain('INVALID_HUMAN_APPROVERS');
  policy({}, human, 'b'.repeat(64));
  expect((await apply()).message).toContain('APPROVAL_SCOPE_MISMATCH');
  write(join(home, 'plan'), canonicalApprovalBytes({ ...plan, hostId: 'b'.repeat(64) }));
  expect((await apply()).message).toContain('INVALID_HUMAN_SIGNATURE');
  expect(fs.existsSync(approvalStatePath(plan.nonce))).toBe(false);
});

it.each(['.git', '.aiwg-location'])('refuses a changed %s route even with the old directory intact', async route => {
  const pointer = join(workspace, route);
  function redirect(name: string) {
    const dir = join(home, name);
    fs.mkdirSync(dir);
    write(pointer, (route === '.git' ? 'gitdir: ' : '') + dir + '\n');
  }
  redirect('original');
  const paths = await interrupt();
  redirect('new');
  expect((await apply('--retry')).message).toContain('HOST_PROJECT_IDENTITY_CHANGED');
  expect(fs.existsSync(paths.registry)).toBe(false);
  expect(fs.existsSync(paths.journal)).toBe(true);
});

it.each(['apply', 'retry'])('refuses a redirected project lock before %s with no publications', async mode => {
  const external = join(home, 'artifacts');
  fs.mkdirSync(external);
  write(join(workspace, '.aiwg-location'), external);
  if (mode === 'apply') expect((await review()).details.plan.publications).toEqual([]);
  else await interrupt();
  const control = join(workspace, '.aiwg'), outside = join(home, 'outside');
  fs.renameSync(control, outside);
  fs.symlinkSync(outside, control);
  const before = fs.statSync(join(outside, 'security'), { bigint: true }).ctimeNs;
  const result = await apply(...(mode === 'apply' ? [] : ['--retry']));
  expect(result.message).toContain('REGISTRY_SYMLINK');
  expect(fs.statSync(join(outside, 'security'), { bigint: true }).ctimeNs).toBe(before);
  expect(fs.existsSync(accountPaths().registry)).toBe(false);
});

for (const retry of [false, true]) {
  it.each(['expiry', 'root expiry', 'revocation'])('checks %s after registry staging under the policy lock on ' + (retry ? 'retry' : 'apply'), async cause => {
    const rootExpiry = Date.now() + 60_000;
    if (cause === 'root expiry') existing(new Date(rootExpiry).toISOString());
    if (retry) await interrupt();
    else await review();
    const paths = accountPaths(), now = Date.now();
    let lockStatus: number | null = null;
    vi.spyOn(runtime.fs, 'fsyncSync').mockImplementation(fd => {
      fs.fsyncSync(fd);
      // The registry is staged in the security directory after the journal and control files.
      if (!fs.existsSync(paths.journal) || !fs.readlinkSync('/proc/self/fd/' + fd).startsWith(join(paths.security, '.registry-'))) return;
      lockStatus = spawnSync('/usr/bin/flock', ['-xn', dirname(anchor.path), '/usr/bin/true'], { timeout: 3000 }).status;
      if (cause === 'expiry') vi.spyOn(Date, 'now').mockReturnValue(now + 16 * 60_000);
      else if (cause === 'root expiry') vi.spyOn(Date, 'now').mockReturnValue(rootExpiry);
      else policy({ revoked: true }); // Even a writer ignoring the lock is detected here.
    });
    const result = await apply(...(retry ? ['--retry'] : []));
    expect(result.message).toContain(cause === 'expiry' ? 'APPROVAL_TIME_INVALID'
      : cause === 'root expiry' ? 'HOST_ROOT_EXPIRED' : 'HUMAN_APPROVER_REQUIRED');
    expect(lockStatus).toBe(1);
    expect(fs.existsSync(paths.registry)).toBe(false);
    expect(fs.existsSync(paths.journal)).toBe(true);
  });
}

it.each(['expired', 'revoked'])('only clears a fully committed journal with the exact %s proof', async cause => {
  existing();
  const paths = await interrupt(true);
  const journal = JSON.parse(fs.readFileSync(paths.journal, 'utf8'));
  const publication = journal.files.find((file: any) => file.afterDigest !== null).path;
  const original = fs.readFileSync(publication), inode = fs.statSync(paths.registry).ino;
  if (cause === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
  else policy({ revoked: true });
  vi.stubEnv('AIWG_CONFINED', '1');
  expect((await apply('--retry')).message).toContain('WORKER_HOST_AUTHORITY_REFUSED');
  vi.stubEnv('AIWG_CONFINED', undefined);
  vi.stubEnv('AIWG_ROLE_BOUNDARY', '1');
  const denied = await apply('--retry');
  expect(denied.exitCode).not.toBe(0);
  expect(denied.message).toContain('OPERATOR_ACTION_REQUIRED');
  vi.stubEnv('AIWG_ROLE_BOUNDARY', undefined);
  const sig = fs.readFileSync(join(home, 'sig'));
  write(join(home, 'sig'), 'invalid');
  expect((await apply('--retry')).message).toContain('HUMAN_APPROVAL_CLAIM_MISMATCH');
  write(join(home, 'sig'), sig);
  const registry = fs.readFileSync(paths.registry);
  fs.appendFileSync(paths.registry, ' ');
  expect((await apply('--retry')).message).toContain('REGISTRY_CAS_CONFLICT');
  expect(fs.existsSync(paths.journal)).toBe(true);
  write(paths.registry, registry);
  write(publication, 'changed');
  expect((await apply('--retry')).message).toContain('HOST_TRANSACTION_PREIMAGE_CONFLICT');
  expect(fs.existsSync(paths.journal)).toBe(true);
  expect(fs.readFileSync(publication, 'utf8')).toBe('changed');
  write(publication, original);
  const published = fs.statSync(publication).ino;
  fs.renameSync(keyPath, keyPath + '.unavailable');
  const result = await apply('--retry');
  expect(result.exitCode, result.message).toBe(0);
  expect(fs.existsSync(paths.journal)).toBe(false);
  expect(fs.statSync(paths.registry).ino).toBe(inode);
  expect(fs.statSync(publication).ino).toBe(published);
  expect(fs.existsSync(approvalStatePath(journal.plan.attemptId))).toBe(true);
  expect((await apply()).exitCode).not.toBe(0);
});

function cli(args: string[]) {
  const fixture = fileURLToPath(new URL('../../../fixtures/host-registry/detached-adoption-cli.mjs', import.meta.url));
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [fixture, home, ...args], {
      cwd: workspace, detached: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
      env: { HOME: home, TMPDIR: tmpdir(), PATH: '/usr/bin', AIWG_NO_UPDATE_CHECK: '1', AIWG_LOG_DISABLE: '1' },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
}

async function cliApproval() {
  const result = await cli(input);
  expect(result.code, result.stderr + result.stdout).toBe(0);
  const plan = JSON.parse(result.stdout);
  expect(result.stdout.trim()).toBe(canonicalApprovalBytes(plan).toString());
  save(plan);
  return ['--apply-plan', join(home, 'plan'), '--approval', join(home, 'sig')];
}

it('redeems one signature exactly once across two detached CLI processes', async () => {
  const args = await cliApproval();
  const signed = fs.readFileSync(join(home, 'plan'));
  const changed = JSON.parse(signed.toString());
  changed.details.argv.push('--interactive');
  write(join(home, 'plan'), canonicalApprovalBytes(changed));
  const refused = await cli(args);
  expect(refused.stdout + refused.stderr).toContain('INVALID_HUMAN_SIGNATURE');
  expect(fs.existsSync(approvalStatePath(changed.nonce))).toBe(false);
  write(join(home, 'plan'), signed);
  const results = await Promise.all([cli(args), cli(args)]);
  expect(results.filter(r => r.code === 0), JSON.stringify(results)).toHaveLength(1);
  expect(results.every(r => r.code !== null)).toBe(true);
  expect(JSON.parse(fs.readFileSync(accountPaths().registry, 'utf8')).revision).toBe(1);
  expect(fs.readdirSync(join(home, '.config/aiwg/human-approval-state'))).toHaveLength(1);
});

it('serializes a detached CLI commit with revocation after pending journal publication', async () => {
  const args = await cliApproval(), paths = accountPaths();
  const fd = fs.openSync(dirname(anchor.path), 'r');
  let result: ReturnType<typeof cli>;
  try {
    execFileSync('/usr/bin/flock', ['-xn', '3'], { stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 3000 });
    result = cli(args);
    await vi.waitFor(() => expect(fs.existsSync(paths.journal)).toBe(true), { timeout: 10000, interval: 10 });
    policy({ revoked: true });
  } finally { fs.closeSync(fd); }
  const refused = await result;
  expect(refused.code).not.toBe(0);
  expect(refused.stdout + refused.stderr).toContain('HUMAN_APPROVER_REQUIRED');
  expect(fs.existsSync(paths.registry)).toBe(false);
  expect(fs.existsSync(paths.journal)).toBe(true);
});
