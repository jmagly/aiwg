import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import fs, { chmodSync, closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireDirectoryLock } from '../../../../src/artifacts/prebuilt-build-lock.js';
import { accountPaths } from '../../../../src/effects/host-registry/files.mjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { byteDigest } from '../../../../src/effects/host-registry/inventory.js';
import { readRegistry, withRegistryLock } from '../../../../src/effects/host-registry/store.mjs';
import { generateLedgerKeySecret } from '../../../../src/effects/keys.js';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { JsonlOperatorDecisionStore, verifyDecisionChain, withDecisionProof } from '../../../../src/audit/operator-decision.js';
import { canonicalApprovalBytes, createHumanApproval, verifyHumanApproval } from '../../../../src/effects/detached-human-approval.js';
import { payloadDigest } from '../../../../src/effects/index.js';
import { withWrittenFileObserver } from '../../../../src/storage/written-files.js';
import { env, setupEffectEnv } from './effect-test-helpers.js';

const human = generateKeyPairSync('ed25519');
const publicKeyPem = human.publicKey.export({ type: 'spki', format: 'pem' });
const keyId = createHash('sha256').update(human.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
const answers = Array.from({ length: 25 }, (_, i) => ({ id: 'q' + i, answer: 'Rehearse option ' + i }));
const hostId = randomBytes(32).toString('hex');
const purpose = 'effect.decision.record';
const planArgs = ['decision', 'plan', '--input', 'answers.json'];
const record = ['decision', 'record', '--plan', 'plan', '--approval', 'approval', '--out', 'audit.jsonl'];
const verify = ['decision', 'verify', '--file', 'audit.jsonl'];
const combinedVerify = ['verify', '--with-decisions', 'audit.jsonl'];
const local = (file: string) => join(env.project, file);
const audit = () => local('audit.jsonl');
const trust = () => join(env.root, 'human-approvers.json');
const state = () => join(env.root, '.config/aiwg/human-approval-state');
const write = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
const install = (extra = {}, id = hostId, file = trust()) => write(file, { schema: 'aiwg.human-approvers.v1', hostId: id,
  approvers: [{ keyId, publicKeyPem, purposes: [purpose], revoked: false, ...extra }] });

function approve(plan: any, signer = human) {
  write(local('plan'), plan);
  writeFileSync(local('approval'), '  ' + sign(null, canonicalApprovalBytes(plan), signer.privateKey).toString('base64') + '\n');
}
async function preview() {
  const result = await env.run(planArgs);
  expect(result.exitCode, result.raw).toBe(0);
  expect(result.raw).toBe(canonicalApprovalBytes(result.json).toString());
  approve(result.json);
  return result.json;
}

let restoreAccount: () => void;
beforeEach(async () => {
  await setupEffectEnv();
  chmodSync(env.project, 0o700);
  restoreAccount = installHostRegistryUnitAccount(env.root, undefined, { allowTmpfs: true });
  env.deps.approvalTestHost = { root: env.root };
  install();
  write(local('answers.json'), answers);
});
afterEach(() => {
  vi.unstubAllEnvs();
  restoreAccount();
  rmSync(env.root, { recursive: true, force: true });
});

describe('detached operator decisions', () => {
  it('uses strict UTF-8 JSON and sorts even numeric keys by code unit', () => {
    expect(canonicalApprovalBytes({ z: [3, 'é'], a: { 2: 0, 10: true } }).toString()).toBe('{"a":{"10":true,"2":0},"z":[3,"é"]}');
    for (const value of [NaN, Infinity, undefined, 1n, new Date(), new Array(2), { x: undefined }, Symbol(), () => 0]) {
      expect(() => canonicalApprovalBytes(value)).toThrow();
    }
  });

  it('plans without writes and records 25 redacted decisions, then links and verifies', async () => {
    const plan = await preview();
    expect(plan).toMatchObject({ purpose, hostId, project: env.project, approverKeyId: keyId,
      details: { answers, destination: audit(), rehearsalOnly: true, reversible: true, priorHead: null } });
    expect(existsSync(audit())).toBe(false);
    expect(existsSync(state())).toBe(false);
    const result = await env.run(record);
    expect(result.exitCode, result.raw).toBe(0);
    const rows = await new JsonlOperatorDecisionStore(audit()).read();
    expect(verifyDecisionChain(rows).ok).toBe(true);
    expect(rows).toHaveLength(25);
    expect(readFileSync(audit(), 'utf8')).not.toContain('Rehearse option');
    expect(statSync(audit()).mode & 0o777).toBe(0o600);
    expect(statSync(state()).mode & 0o777).toBe(0o700);
    expect(statSync(join(state(), plan.nonce + '.json')).mode & 0o777).toBe(0o600);
    for (const field of ['event_id', 'record_hash'] as const) {
      expect(new Set(rows.map(row => row[field])).size).toBe(25);
      for (const row of rows) expect(row[field]).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
    expect(result.json.links).toEqual(rows.map(row => ({ operatorDecisionEventId: row.event_id, operatorDecisionRecordHash: row.record_hash })));
    env.clock.now += 3600_000;
    expect((await env.run(verify)).json).toMatchObject({ ok: true, signed: true, records: 25 });
    const links = Object.entries(result.json.links[0]).flatMap(([k, v]) => ['--link', k + '=' + v]);
    const linked = await env.run(['record', '--kind', 'file.digest', '--target', 'file:demo', '--payload-digest', payloadDigest('demo'), '--unverified', ...links]);
    expect(linked.exitCode, linked.raw).toBe(0);
    const combined = ['verify', '--with-decisions', audit()];
    expect((await env.run(combined)).json.decisions).toMatchObject({ signed: true, linked: 1, events: 1 });
    expect((await env.run([...combined, '--format', 'text'])).raw).toContain('decision links (signed)');
    writeFileSync(audit(), rows.slice(0, -1).map(row => JSON.stringify(row)).join('\n') + '\n');
    expect((await env.run(verify)).json).toMatchObject({
      schema: 'aiwg.effect.decision.verify.v1', ok: false, signed: false, records: 24, exitCode: 6, reason: 'decision-batch',
    });
    expect((await env.run(combined)).json).toMatchObject({
      schema: 'aiwg.effect.verify.v1', ok: false, exitCode: 6, records: 1, failures: [{ reason: 'decision-batch' }],
      decisions: { records: 24, signed: false, chain: 'intact', linked: 1, events: 1, reason: 'decision-batch' },
    });
  });

  it('plans, records and verifies relative files through the same workspace symlink', async () => {
    const alias = join(env.root, 'alias');
    symlinkSync(env.project, alias);
    const run = (args: string[]) => env.run([...args, '--project-dir', alias]);
    const plan = await run(planArgs);
    expect(plan.json.details.destination).toBe(audit());
    approve(plan.json);
    expect((await run(record)).exitCode).toBe(0);
    expect((await run(verify)).json).toMatchObject({ exitCode: 0, signed: true });
    expect((await run(combinedVerify)).json).toMatchObject({ exitCode: 0, decisions: { signed: true } });
    for (const args of [verify, combinedVerify]) {
      const result = await run([...args.slice(0, -1), join(alias, 'audit.jsonl')]);
      expect(result.exitCode, result.raw).toBe(0);
      expect((result.json.decisions ?? result.json).signed).toBe(true);
    }
    renameSync(audit(), local('moved.jsonl'));
    symlinkSync(local('moved.jsonl'), audit());
    for (const args of [verify, combinedVerify]) expect((await run(args)).exitCode).toBe(6);
  });

  it('treats absent receipt directories as missing evidence without creating them or ignoring unsafe ancestors', async () => {
    await preview();
    expect((await env.run(record)).exitCode).toBe(0);
    renameSync(state(), join(env.root, 'saved'));
    for (const path of [state(), join(env.root, '.config/aiwg'), join(env.root, '.config')]) {
      if (existsSync(path)) renameSync(path, path + '.saved');
      expect((await env.run(verify)).json).toMatchObject({
        schema: 'aiwg.effect.decision.verify.v1', ok: false, signed: false, exitCode: 6, reason: 'decision-receipt',
      });
      expect((await env.run(combinedVerify)).json).toMatchObject({
        schema: 'aiwg.effect.verify.v1', ok: false, exitCode: 6, failures: [{ reason: 'decision-receipt' }],
        decisions: { records: 25, signed: false, chain: 'intact' },
      });
      expect(existsSync(path)).toBe(false);
    }
    mkdirSync(join(env.root, '.config'));
    chmodSync(join(env.root, '.config'), 0o770);
    expect((await env.run(verify)).json.reason).toBe('unsafe-approval-state');
  });

  it('rejects missing inputs and missing destination parents without an internal error', async () => {
    await preview();
    for (const args of [
      ['decision', 'plan', '--input', 'missing.json'], [...planArgs, '--out', 'missing/out.jsonl'],
      [...record.slice(0, -1), 'missing/out.jsonl'], record.map(arg => arg === 'plan' ? 'missing' : arg),
      record.map(arg => arg === 'approval' ? 'missing' : arg),
    ]) expect((await env.run(args)).json).toMatchObject({ exitCode: 6, error: { reason: 'decision-path' } });
    expect(existsSync(state())).toBe(false);
  });

  it.each(['fifo', 'symlink', 'hardlink', 'oversize'])('refuses %s before parsing decision files', async kind => {
    await preview();
    const inputs: [string, number, string[][]][] = [
      ['audit.jsonl', 16 * 1024 ** 2, [verify, combinedVerify, planArgs, record]],
      ['answers.json', 512 * 1024, [planArgs, record]],
      ['plan', 1024 ** 2, [record]], ['approval', 1024, [record]],
    ];
    for (const [name, limit, commands] of inputs) {
      const path = local(name);
      const original = path + '.old';
      if (existsSync(path)) renameSync(path, original);
      else write(original, {});
      if (kind === 'fifo') expect(spawnSync('mkfifo', [path], { timeout: 3000 }).status).toBe(0);
      if (kind === 'symlink') symlinkSync(original, path);
      if (kind === 'hardlink') linkSync(original, path);
      if (kind === 'oversize') { write(path, {}); truncateSync(path, limit + 1); }
      for (const args of commands) {
        const result = await env.run(args);
        expect(result.exitCode, name + ' ' + result.raw).toBe(6);
        expect(result.json.failures?.[0].reason ?? result.json.error.reason).toBe('decision-path');
      }
      rmSync(path);
      if (name !== 'audit.jsonl') renameSync(original, path);
    }
    expect(existsSync(audit())).toBe(false);
  });

  it('checks input and verification parents before reading project files', async () => {
    await preview();
    expect((await env.run(record)).exitCode).toBe(0);
    chmodSync(env.project, 0o770);
    for (const args of [verify, combinedVerify]) expect((await env.run(args)).exitCode).toBe(6);
    chmodSync(env.project, 0o700);
    mkdirSync(local('input'));
    renameSync(local('answers.json'), local('input/answers.json'));
    chmodSync(local('input'), 0o770);
    expect((await env.run(['decision', 'plan', '--input', 'input/answers.json'])).exitCode).toBe(6);
  });

  it('rejects malformed plans and details before redemption', async () => {
    const plan = await preview();
    for (const value of [null, [], false, 0, '', { expiresAt: { toString: 1 } }]) {
      for (const bad of [value, { ...plan, details: value }]) {
        approve(bad);
        expect((await env.run(record)).exitCode).toBe(6);
      }
    }
    expect(existsSync(audit())).toBe(false);
  });

  it('never replaces falsy or malformed receipts on retry', async () => {
    const plan = await preview();
    expect((await env.run(record)).exitCode).toBe(0);
    const path = join(state(), plan.nonce + '.json');
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    const pending = { ...saved, complete: false };
    renameSync(audit(), local('saved.jsonl'));
    for (const value of [null, false, 0, '', [], {}, { ...pending, at: null }, { ...pending, result: null },
      { ...pending, result: {} }, { ...pending, result: [null, ...saved.result.slice(1)] },
      { ...pending, result: [{ ...saved.result[0], proof: null }, ...saved.result.slice(1)] }]) {
      write(path, value);
      const retry = await env.run(record);
      expect(retry.exitCode, retry.raw).toBe(6);
      expect(readFileSync(path, 'utf8')).toBe(JSON.stringify(value));
      expect(existsSync(audit())).toBe(false);
    }
  });

  it('excludes retired routine keys from human approval', async () => {
    const rotated = await env.run(['keys', 'rotate', '--reason', 'scheduled']);
    expect(rotated.exitCode, rotated.raw).toBe(0);
    const retired = rotated.json.keys.find((key: any) => key.status === 'retired');
    install({ keyId: retired.keyid.slice(7), publicKeyPem: '-----BEGIN PUBLIC KEY-----\n' + retired.publicKey + '\n-----END PUBLIC KEY-----\n' });
    expect((await env.run(planArgs)).json.error.reason).toBe('decision-binding');
  });

  it('does not mistake a compromise rotation reason for historical revocation', async () => {
    await preview();
    expect((await env.run(record)).exitCode).toBe(0);
    const rotated = await env.run(['keys', 'rotate', '--reason', 'compromise']);
    expect(rotated.json.keys[0].status).toBe('retired');
    expect((await env.run(verify)).json).toMatchObject({ ok: true, signed: true });
  });

  it('uses opaque per-row correlations even for repeated yes/no answers', async () => {
    const short = [{ id: 'q1', answer: 'yes' }, { id: 'q2', answer: 'no' }];
    write(local('answers.json'), short);
    for (let i = 0; i < 2; i++) {
      await preview();
      expect((await env.run(record)).exitCode).toBe(0);
    }
    const rows = await new JsonlOperatorDecisionStore(audit()).read();
    expect(new Set(rows.map(row => row.correlation.prompt_id)).size).toBe(4);
    for (const answer of short) {
      const guess = createHash('sha256').update(canonicalApprovalBytes(answer)).digest('hex');
      expect(readFileSync(audit(), 'utf8')).not.toContain(guess);
    }
    expect((await env.run(verify)).json.signed).toBe(true);
  });

  it('checks links on the verified segment even if it disappears during the checkpoint read', async () => {
    await preview();
    expect((await env.run(record)).exitCode).toBe(0);
    const missing = payloadDigest('missing-event');
    const intent = await env.run(['intent', '--kind', 'file.digest', '--target', 'file:demo',
      '--payload-digest', payloadDigest('demo'), '--link', 'operatorDecisionEventId=' + missing]);
    expect(intent.exitCode, intent.raw).toBe(0);
    const segment = join(env.ledgerDir(), 'segments/cli.jsonl');
    const result = await env.run(['verify', '--with-decisions', audit()], {
      sink: { ...env.deps.sink!, async latest() { writeFileSync(segment, ''); return null; } },
    });
    expect(result.exitCode, result.raw).toBe(6);
    expect(result.json.decisions).toMatchObject({ signed: true, linked: 1 });
    expect(result.json.failures).toEqual([expect.objectContaining({ reason: 'decision-event-missing', operatorDecisionEventId: missing })]);
    expect(result.json).not.toHaveProperty('segments');
  });

  it('binds both approval purposes to protected enrollment even with identical hostname, UID, keys, paths and head', async () => {
    const other = join(env.root, 'other');
    mkdirSync(other, { mode: 0o700 });
    const otherId = randomBytes(32).toString('hex');
    install({}, otherId, join(other, 'human-approvers.json'));
    const plan = await preview();
    const original = await env.run(record);
    expect(original.exitCode).toBe(0);
    renameSync(audit(), local('first.jsonl'));
    const replay = await env.run(record, { approvalTestHost: { root: other } });
    expect(replay.json.error.reason).toBe('approval-binding');
    expect(existsSync(audit())).toBe(false);
    expect(existsSync(join(other, '.config'))).toBe(false);
    const { hostId: _id, ...legacy } = plan;
    approve(legacy);
    expect((await env.run(record)).json.error.reason).toBe('approval-binding');
    install({}, 'bad');
    expect((await env.run(planArgs)).json.error.reason).toBe('unsafe-human-trust');

    const adopt = 'effect.keys.adopt';
    install({ purposes: [adopt] });
    install({ purposes: [adopt] }, otherId, join(other, 'human-approvers.json'));
    const setup = createHumanApproval(adopt, env.project, {}, env.clock.now, keyId, env.deps.approvalTestHost);
    expect(setup.hostId).toBe(hostId);
    const sig = sign(null, canonicalApprovalBytes(setup), human.privateKey).toString('base64');
    verifyHumanApproval(setup, sig, adopt, env.project, env.clock.now, env.deps.approvalTestHost);
    expect(() => verifyHumanApproval(setup, sig, adopt, env.project, env.clock.now, { root: other })).toThrow(/approval-binding/);
  });

  it('refuses writable audit directories and a swapped ancestor after staging, cleaning up via the pinned parent', async () => {
    const folder = local('folder');
    const nested = join(folder, 'nested');
    const outside = join(env.root, 'outside');
    mkdirSync(nested, { recursive: true, mode: 0o700 });
    mkdirSync(join(outside, 'nested'), { recursive: true, mode: 0o700 });
    const destination = 'folder/nested/audit.jsonl';
    const args = [...planArgs, '--out', destination];
    chmodSync(folder, 0o770);
    expect((await env.run(args)).exitCode).not.toBe(0);
    chmodSync(folder, 0o700);
    approve((await env.run(args)).json);
    let swapped = false;
    const result = await env.run([...record.slice(0, -1), destination], { clock() {
      if (!swapped && readdirSync(nested).some(name => name.endsWith('.tmp'))) {
        renameSync(folder, local('original'));
        symlinkSync(outside, folder);
        swapped = true;
      }
      return env.clock.now;
    } });
    expect(swapped).toBe(true);
    expect(result.exitCode).not.toBe(0);
    expect(readdirSync(join(outside, 'nested'))).toEqual([]);
    expect(readdirSync(local('original/nested'))).toEqual([]);
  });

  it('refuses publication when the first approver is revoked while staging a second batch', async () => {
    await preview();
    expect((await env.run(record)).exitCode).toBe(0);
    const before = readFileSync(audit());
    const second = generateKeyPairSync('ed25519');
    const secondId = createHash('sha256').update(second.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
    const policy = JSON.parse(readFileSync(trust(), 'utf8'));
    policy.approvers.push({ keyId: secondId, publicKeyPem: second.publicKey.export({ type: 'spki', format: 'pem' }),
      purposes: [purpose], revoked: false });
    write(trust(), policy);
    const plan = await env.run([...planArgs, '--approver-key-id', secondId]);
    expect(plan.exitCode, plan.raw).toBe(0);
    approve(plan.json, second);
    const result = await env.run(record, { clock() {
      if (!policy.approvers[0].revoked && readdirSync(env.project).some(name => name.endsWith('.tmp'))) {
        policy.approvers[0].revoked = true;
        write(trust(), policy);
      }
      return env.clock.now;
    } });
    expect(policy.approvers[0].revoked).toBe(true);
    expect(result.exitCode, result.raw).toBe(6);
    expect(result.json.error.reason).toBe('human-approver-unavailable');
    expect(readFileSync(audit())).toEqual(before);
    expect(readdirSync(env.project).some(name => name.endsWith('.tmp'))).toBe(false);
  });

  it.each(['expire', 'revoke', 'administration'])('fences publication after staging during %s', async change => {
    const plan = await preview();
    const dir = openSync(env.root, 'r');
    let staged = false;
    try {
      const result = await env.run(record, { clock() {
        if (!staged && readdirSync(env.project).some(name => name.endsWith('.tmp'))) {
          staged = true;
          if (change === 'expire') env.clock.now = Date.parse(plan.expiresAt);
          if (change === 'revoke') install({ revoked: true });
          if (change === 'administration') {
            const locked = spawnSync('/usr/bin/flock', ['-xn', '3'], { timeout: 3000, stdio: ['ignore', 'ignore', 'ignore', dir] });
            expect(locked.status).toBe(0);
          }
        }
        return env.clock.now;
      } });
      expect(staged).toBe(true);
      expect(result.exitCode, result.raw).toBe(6);
      expect(result.json.error.reason).toBe(change === 'expire' ? 'approval-binding'
        : change === 'revoke' ? 'human-approver-unavailable' : 'approval-authority-lock');
      expect(existsSync(audit())).toBe(false);
      expect(readdirSync(env.project).some(name => name.endsWith('.tmp'))).toBe(false);
    } finally { closeSync(dir); }
  });

  it('samples expiry again after signature verification while holding both publication locks', async () => {
    const plan = await preview();
    let observedSharedLock = false;
    const result = await env.run(record, { clock() {
      if (existsSync(join(env.ledgerDir(), 'locks/keyring.lock'))) {
        const dir = openSync(env.root, 'r');
        try {
          const exclusive = spawnSync('/usr/bin/flock', ['-xn', '3'], { timeout: 3000, stdio: ['ignore', 'ignore', 'ignore', dir] });
          if (exclusive.status === 1) {
            if (observedSharedLock) return Date.parse(plan.expiresAt);
            observedSharedLock = true;
          }
        } finally { closeSync(dir); }
      }
      return env.clock.now;
    } });
    expect(observedSharedLock).toBe(true);
    expect(result.json.error.reason).toBe('approval-binding');
    expect(existsSync(audit())).toBe(false);
  });

  it('serializes concurrent redemption, rejects stale plans and extends a verified chain', async () => {
    const stale = await preview();
    await preview();
    const results = await Promise.all([env.run(record), env.run(record)]);
    expect(results.map(r => r.exitCode).sort(), JSON.stringify(results.map(r => r.json.error))).toEqual([0, 6]);
    expect((await env.run(record)).json.error.reason).toBe('approval-replay');
    approve(stale);
    expect((await env.run(record)).json.error.reason).toBe('decision-stale-head');
    expect((await preview()).details.priorHead).toMatch(/^sha256:/);
    expect((await env.run(record)).exitCode).toBe(0);
    expect((await env.run(verify)).json).toMatchObject({ signed: true, records: 50 });
  });

  it('keeps the receipt pending until the renamed audit directory sync succeeds on retry', async () => {
    const plan = await preview();
    const receipt = join(state(), plan.nonce + '.json');
    const sync = fs.fsyncSync;
    const parent = statSync(env.project);
    const fault = vi.spyOn(fs, 'fsyncSync').mockImplementation(fd => {
      const st = fs.fstatSync(fd);
      if (st.dev === parent.dev && st.ino === parent.ino && existsSync(audit())) throw new Error('sync failed');
      sync(fd);
    });
    try {
      syncBuiltinESMExports();
      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await env.run(record)).exitCode).not.toBe(0);
        expect(existsSync(audit())).toBe(true);
        expect(JSON.parse(readFileSync(receipt, 'utf8')).complete).toBe(false);
      }
    } finally {
      fault.mockRestore();
      syncBuiltinESMExports();
    }
    expect((await env.run(record)).exitCode).toBe(0);
    expect((await env.run(verify)).json).toMatchObject({ signed: true, records: 25 });
  });

  it.each(['prepared', 'published'])('recovers interrupted %s batch without a second signature or append', async stage => {
    await preview();
    const interrupted = await withWrittenFileObserver(async path => {
      if (stage === 'prepared' ? path.startsWith(state()) : path === audit()) throw new Error('interrupted');
    }, () => env.run(record));
    expect(interrupted.exitCode).not.toBe(0);
    expect(existsSync(audit())).toBe(stage === 'published');
    const retry = await env.run(record, { keyStore() { throw new Error('must not sign again'); } });
    expect(retry.exitCode, retry.raw).toBe(0);
    expect((await env.run(verify)).json).toMatchObject({ signed: true, records: 25 });
    expect((await env.run(record)).exitCode).toBe(6);
  });

  it.each(['prepared', 'partial', 'published'])('only finalizes an exact already-published batch after expiry (%s)', async stage => {
    const plan = await preview();
    const receipt = join(state(), plan.nonce + '.json');
    const interrupted = await withWrittenFileObserver(async path => {
      if (path === (stage === 'prepared' ? receipt : audit())) throw new Error('interrupted');
    }, () => env.run(record));
    expect(interrupted.exitCode).not.toBe(0);
    expect(JSON.parse(readFileSync(receipt, 'utf8')).complete).toBe(false);
    if (stage === 'partial') writeFileSync(audit(), readFileSync(audit(), 'utf8').split('\n')[0] + '\n');
    const before = existsSync(audit()) ? statSync(audit()) : undefined;
    env.clock.now = Date.parse(plan.expiresAt);
    rmSync(local('answers.json'));
    const retry = await env.run(record, { keyStore() { throw new Error('no signing during recovery'); } });
    expect(retry.exitCode, retry.raw).toBe(stage === 'published' ? 0 : 6);
    expect(JSON.parse(readFileSync(receipt, 'utf8')).complete).toBe(stage === 'published');
    if (before) expect(statSync(audit())).toMatchObject({ ino: before.ino, mtimeMs: before.mtimeMs, size: before.size });
    else expect(existsSync(audit())).toBe(false);
    if (stage === 'published') {
      expect((await env.run(verify)).json).toMatchObject({ signed: true, records: 25 });
      expect((await env.run(record)).exitCode).toBe(6);
    }
  });

  it('refuses an expired first submission without creating replay state', async () => {
    const plan = await preview();
    env.clock.now = Date.parse(plan.expiresAt);
    expect((await env.run(record)).json.error.reason).toBe('approval-binding');
    expect(existsSync(state())).toBe(false);
  });

  it('rejects setup consent, changed plans, input, destination, expired and revoked approvals', async () => {
    const plan = await preview();
    approve({ ...plan, purpose: 'effect.keys.adopt' });
    expect((await env.run(record)).exitCode).toBe(6);
    approve(plan);
    write(local('plan'), { ...plan, nonce: 'a'.repeat(64) });
    expect((await env.run(record)).json.error.reason).toBe('approval-signature');
    approve(plan);
    expect((await env.run([...record.slice(0, -1), 'other.jsonl'])).exitCode).toBe(6);
    write(local('answers.json'), answers.slice().reverse());
    expect((await env.run(record)).json.error.reason).toBe('decision-input-changed');
    write(local('answers.json'), answers);
    install({ revoked: true });
    expect((await env.run(record)).exitCode).toBe(6);
    install();
    env.clock.now = Date.parse(plan.expiresAt);
    expect((await env.run(record)).exitCode).toBe(6);
    expect(existsSync(audit())).toBe(false);
  });

  it('denies worker channels, untrusted keys and unsafe paths before signing', async () => {
    const plan = await preview();
    for (const marker of ['AIWG_ROLE_BOUNDARY', 'AIWG_WORKER_INVOCATION_ID', 'AIWG_CONFINED_CONDUCTOR']) {
      expect((await env.run(record, { env: { [marker]: '1' } })).exitCode).not.toBe(0);
    }
    expect((await env.run([...planArgs, '--trust', trust()])).exitCode).toBe(2);
    install({ keyId: 'a'.repeat(64) });
    expect((await env.run(record)).exitCode).toBe(6);
    install({ purposes: ['effect.keys.adopt'] });
    expect((await env.run(record)).exitCode).toBe(6);
    install();
    chmodSync(trust(), 0o666);
    expect((await env.run(record)).exitCode).toBe(6);
    rmSync(trust());
    install();
    const ring = JSON.parse(readFileSync(join(env.ledgerDir(), 'keyring.json'), 'utf8'));
    install({ keyId: plan.details.signerKeyId.slice(7), publicKeyPem: '-----BEGIN PUBLIC KEY-----\n' + ring.keys[0].publicKey + '\n-----END PUBLIC KEY-----\n' });
    expect((await env.run(planArgs)).json.error.reason).toBe('decision-binding');
    rmSync(trust());
    symlinkSync(local('answers.json'), trust());
    expect((await env.run(planArgs)).exitCode).toBe(6);
    expect(existsSync(audit())).toBe(false);
  });

  it('checks retained evidence and current human trust, even with an intact chain', async () => {
    const plan = await preview();
    expect((await env.run(record)).exitCode).toBe(0);
    install({ revoked: true });
    expect((await env.run(verify)).exitCode).toBe(6);
    install();
    const path = join(state(), plan.nonce + '.json');
    const receipt = JSON.parse(readFileSync(path, 'utf8'));
    receipt.plan.details.answers.reverse();
    write(path, receipt);
    expect((await env.run(verify)).exitCode).toBe(6);
  });

  it('rejects a rehashed forgery even if the host copy was also changed', async () => {
    const plan = await preview();
    expect((await env.run(record)).exitCode).toBe(0);
    const path = join(state(), plan.nonce + '.json');
    const receipt = JSON.parse(readFileSync(path, 'utf8'));
    const last = receipt.result.pop();
    last.proof.signature = receipt.result[0].proof.signature;
    receipt.result.push(withDecisionProof(last, last.proof));
    expect(verifyDecisionChain(receipt.result).ok).toBe(true);
    write(path, receipt);
    writeFileSync(audit(), receipt.result.map((row: unknown) => JSON.stringify(row)).join('\n') + '\n');
    expect((await env.run(verify)).json.error.reason).toBe('decision-signature');
  });

  it('rejects writable replay state, malformed signatures and symlink destinations', async () => {
    const plan = await preview();
    writeFileSync(local('approval'), 'Zm9v');
    expect((await env.run(record)).json.error.reason).toBe('approval-signature');
    approve(plan);
    symlinkSync(local('answers.json'), audit());
    expect((await env.run(record)).exitCode).toBe(6);
    rmSync(audit());
    mkdirSync(state(), { recursive: true, mode: 0o700 });
    chmodSync(state(), 0o770);
    expect((await env.run(record)).json.error.reason).toBe('unsafe-approval-state');
    expect(existsSync(audit())).toBe(false);
  });

  async function registeredPlan() {
    vi.stubEnv('AIWG_CONFIG', join(env.root, '.config/aiwg'));
    const cwd = join(env.root, 'enrolled');
    mkdirSync(join(cwd, '.aiwg'), { recursive: true, mode: 0o700 });
    const path = join(env.root, 'routine');
    writeFileSync(path, generateLedgerKeySecret(), { mode: 0o600 });
    const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'example', keyProvider: { type: 'file', path } } }));
    writeFileSync(join(cwd, '.aiwg/aiwg.config'), config, { mode: 0o600 });
    const bootstrap = async (args: string[]) => {
      const result = await registryKeysCommand({ cwd, args: ['keys', ...args, '--interactive'] } as any, {}, { confirm: async () => {} });
      expect(result?.exitCode, result?.message).toBe(0);
    };
    await bootstrap(['adopt', '--workspace', cwd, '--tenant', 'local', '--project', 'example', '--expected-config-digest', byteDigest(config),
      '--expected-registry-digest', 'absent', '--trust', 'none', '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant',
      '--subsystem', 'delivery', '--dormant', '--subsystem', 'custom', '--id', 'fixture-custom', '--kind', 'file', '--path', path, '--confirm-loaded-key']);
    await bootstrap(['init', '--workspace', cwd, '--subsystem', 'custom', '--expected-registry-digest', (await readRegistry()).digest]);
    const run = (args: string[], clock = Date.now) => env.run([...args, '--project-dir', cwd, '--subsystem', 'custom'],
      { keyStore: undefined, clock, lockTimeoutMs: 500 });
    write(join(cwd, 'answers.json'), answers);
    const plan = await run(planArgs);
    expect(plan.exitCode, plan.raw).toBe(0);
    write(join(cwd, 'plan'), plan.json);
    writeFileSync(join(cwd, 'approval'), sign(null, Buffer.from(plan.raw), human.privateKey).toString('base64'));
    return { cwd, path, run, nonce: plan.json.nonce };
  }

  it('recovers both publication locks after a recorder dies immediately before audit rename', async () => {
    const { cwd, run, nonce } = await registeredPlan();
    const fixture = fileURLToPath(new URL('../../../fixtures/host-registry/decision-record-crash.mjs', import.meta.url));
    const child = spawnSync(process.execPath, [fixture, env.root, ...record, '--subsystem', 'custom'], {
      cwd, encoding: 'utf8', timeout: 15000, env: { HOME: env.root, TMPDIR: env.root, PATH: '/usr/bin' },
    });
    expect(child.signal, child.stderr + child.stdout).toBe('SIGKILL');
    const keyring = join(cwd, '.aiwg/effects/custom/locks/keyring.lock');
    expect(readFileSync(join(keyring, 'owner'), 'utf8').split(':')[0]).toBe(String(child.pid));
    expect(JSON.parse(readFileSync(accountPaths().lock, 'utf8')).pid).toBe(child.pid);
    const receipt = () => JSON.parse(readFileSync(join(state(), nonce + '.json'), 'utf8'));
    const prepared = receipt();
    expect(prepared.complete).toBe(false);
    expect(existsSync(join(cwd, 'audit.jsonl'))).toBe(false);
    const result = await run(record);
    expect(result.exitCode, result.raw).toBe(0);
    expect(receipt()).toEqual({ ...prepared, complete: true });
    expect(await new JsonlOperatorDecisionStore(join(cwd, 'audit.jsonl')).read()).toEqual(prepared.result);
    expect((await run(verify)).json).toMatchObject({ signed: true, records: 25 });
    expect(existsSync(keyring)).toBe(false);
    expect(existsSync(accountPaths().lock)).toBe(false);
  });

  it('waits for a live registry owner before enrollment', async () => {
    const { cwd, run } = await registeredPlan();
    const paths = accountPaths();
    let pending: ReturnType<typeof run>;
    await withRegistryLock(paths, async assertOwned => {
      pending = run(record);
      await vi.waitFor(() => expect(readdirSync(paths.security).some(name => name.includes('.candidate-'))).toBe(true));
      assertOwned();
      expect(existsSync(join(cwd, 'audit.jsonl'))).toBe(false);
    });
    expect((await pending!).exitCode).toBe(0);
  });

  it('leaves a live keyring lock intact until its owner releases it', async () => {
    await preview();
    const lock = join(env.ledgerDir(), 'locks/keyring.lock');
    const release = await acquireDirectoryLock(lock);
    try {
      const owner = readFileSync(join(lock, 'owner'));
      const result = await env.run(record, { lockTimeoutMs: 50 });
      expect(result.json.error.reason).toBe('lock-timeout');
      expect(readFileSync(join(lock, 'owner'))).toEqual(owner);
      expect(existsSync(audit())).toBe(false);
    } finally { await release(); }
    expect((await env.run(record)).exitCode).toBe(0);
  });

  it.each(['.git', '.aiwg-location'])('refuses %s changes under the publication locks', async route => {
    const { cwd, run } = await registeredPlan();
    let changed = false;
    const result = await run(record, () => {
      if (!changed && existsSync(accountPaths().lock)) {
        changed = true;
        writeFileSync(join(cwd, route), (route === '.git' ? 'gitdir: ' : '') + env.artifacts + '\n');
      }
      return Date.now();
    });
    expect(changed).toBe(true);
    expect(result.exitCode, result.raw).toBe(6);
    expect(result.json.error.reason).toBe('decision-workspace-changed');
    expect(existsSync(join(cwd, 'audit.jsonl'))).toBe(false);
    rmSync(join(cwd, route));
    expect((await run(record)).exitCode).toBe(0);
  });

  it('refuses a human key registered as another host provider', async () => {
    const { run } = await registeredPlan();
    const { registry } = await readRegistry();
    registry.providers.push({ ...registry.providers[0], id: 'other-routine', path: join(env.root, 'other-routine'),
      publicSpkiDer: human.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') });
    write(accountPaths().registry, registry);
    for (const args of [planArgs, record]) {
      const result = await run(args);
      expect(result.json.error.reason, result.raw).toBe('decision-binding');
    }
  });

  it('uses a registered signer in an isolated host account without a terminal or injected key store', async () => {
    const { cwd, path, run } = await registeredPlan();
    const result = await run(record);
    expect(result.exitCode, result.raw).toBe(0);
    expect((await run(verify)).json).toMatchObject({ signed: true, records: 25 });
    const alias = join(env.root, 'registered-alias');
    symlinkSync(cwd, alias);
    for (const args of [verify, combinedVerify]) {
      const checked = await env.run([...args, '--project-dir', alias, '--subsystem', 'custom'], { keyStore: undefined, clock: Date.now });
      expect(checked.exitCode, checked.raw).toBe(0);
      expect((checked.json.decisions ?? checked.json).signed).toBe(true);
    }
    writeFileSync(path, generateLedgerKeySecret());
    const next = await run(planArgs);
    expect(next.exitCode, next.raw).toBe(0);
    write(join(cwd, 'plan'), next.json);
    writeFileSync(join(cwd, 'approval'), sign(null, Buffer.from(next.raw), human.privateKey).toString('base64'));
    expect((await run(record)).exitCode).not.toBe(0);
    renameSync(join(env.root, '.config'), join(env.root, 'saved-config'));
    expect((await run(verify)).json).toMatchObject({ exitCode: 6, reason: 'decision-receipt' });
  });

  it('reads v1 chains as unsigned and refuses mixed writes', async () => {
    await new JsonlOperatorDecisionStore(audit()).append({
      kind: 'approval', outcome: 'approved', actor: { id: 'one', type: 'human', authentication: 'local' },
      reason: 'legacy answer', context: {}, classification: 'internal', correlation: { issue_id: '1' },
    });
    expect((await env.run(verify)).json).toMatchObject({ ok: true, signed: false });
    expect((await env.run(['verify', '--with-decisions', audit(), '--format', 'text'])).raw).toContain('decision links (unsigned)');
    expect((await env.run(planArgs)).exitCode).toBe(6);
    chmodSync(env.project, 0o770);
    for (const args of [verify, combinedVerify]) {
      const result = await env.run(args);
      expect(result.exitCode, result.raw).toBe(0);
      expect((result.json.decisions ?? result.json).signed).toBe(false);
    }
    chmodSync(env.project, 0o700);
    linkSync(audit(), local('hardlink.jsonl'));
    for (const args of [verify, combinedVerify]) {
      const result = await env.run(args);
      expect(result.exitCode, result.raw).toBe(0);
      expect((result.json.decisions ?? result.json).signed).toBe(false);
    }
    rmSync(local('hardlink.jsonl'));
    const target = join(env.root, 'legacy.jsonl');
    renameSync(audit(), target);
    symlinkSync(target, audit());
    for (const args of [verify, combinedVerify]) {
      const result = await env.run(args);
      expect(result.exitCode, result.raw).toBe(0);
      expect((result.json.decisions ?? result.json).signed).toBe(false);
    }
    truncateSync(target, 16 * 1024 ** 2 + 1);
    for (const args of [verify, combinedVerify]) expect((await env.run(args)).exitCode).toBe(6);
  });
});
