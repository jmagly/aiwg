import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { byteDigest } from '../../../../src/effects/host-registry/inventory.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { generateLedgerKeySecret } from '../../../../src/effects/keys.js';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { JsonlOperatorDecisionStore, verifyDecisionChain, withDecisionProof } from '../../../../src/audit/operator-decision.js';
import { canonicalApprovalBytes } from '../../../../src/effects/detached-human-approval.js';
import { payloadDigest } from '../../../../src/effects/index.js';
import { withWrittenFileObserver } from '../../../../src/storage/written-files.js';
import { env, setupEffectEnv } from './effect-test-helpers.js';

const human = generateKeyPairSync('ed25519');
const publicKeyPem = human.publicKey.export({ type: 'spki', format: 'pem' });
const keyId = createHash('sha256').update(human.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
const answers = Array.from({ length: 25 }, (_, i) => ({ id: 'q' + i, answer: 'Rehearse option ' + i }));
const purpose = 'effect.decision.record';
const planArgs = ['decision', 'plan', '--input', 'answers.json'];
const record = ['decision', 'record', '--plan', 'plan', '--approval', 'approval', '--out', 'audit.jsonl'];
const verify = ['decision', 'verify', '--file', 'audit.jsonl'];
const local = (file: string) => join(env.project, file);
const audit = () => local('audit.jsonl');
const trust = () => join(env.root, 'human-approvers.json');
const state = () => join(env.root, '.config/aiwg/human-approval-state');
const write = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
const install = (extra = {}) => write(trust(), { schema: 'aiwg.human-approvers.v1',
  approvers: [{ keyId, publicKeyPem, purposes: [purpose], revoked: false, ...extra }] });

function approve(plan: any) {
  write(local('plan'), plan);
  writeFileSync(local('approval'), '  ' + sign(null, canonicalApprovalBytes(plan), human.privateKey).toString('base64') + '\n');
}
async function preview() {
  const result = await env.run(planArgs);
  expect(result.exitCode, result.raw).toBe(0);
  expect(result.raw).toBe(canonicalApprovalBytes(result.json).toString());
  approve(result.json);
  return result.json;
}

beforeEach(async () => {
  await setupEffectEnv();
  env.deps.approvalTestHost = { root: env.root };
  install();
  write(local('answers.json'), answers);
});
afterEach(() => rmSync(env.root, { recursive: true, force: true }));

describe('detached operator decisions', () => {
  it('uses strict UTF-8 JSON and sorts even numeric keys by code unit', () => {
    expect(canonicalApprovalBytes({ z: [3, 'é'], a: { 2: 0, 10: true } }).toString()).toBe('{"a":{"10":true,"2":0},"z":[3,"é"]}');
    for (const value of [NaN, Infinity, undefined, 1n, new Date(), new Array(2), { x: undefined }, Symbol(), () => 0]) {
      expect(() => canonicalApprovalBytes(value)).toThrow();
    }
  });

  it('plans without writes and records 25 redacted decisions, then links and verifies', async () => {
    const plan = await preview();
    expect(plan).toMatchObject({ purpose, project: env.project, approverKeyId: keyId,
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
    writeFileSync(audit(), rows.slice(0, -1).map(row => JSON.stringify(row)).join('\n') + '\n');
    expect((await env.run(verify)).exitCode).toBe(6);
    expect((await env.run(combined)).exitCode).toBe(6);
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

  it('uses a registered signer in an isolated host account without a terminal or injected key store', async () => {
    const restore = installHostRegistryUnitAccount(env.root, undefined, { allowTmpfs: true });
    vi.stubEnv('AIWG_CONFIG', join(env.root, '.config/aiwg'));
    try {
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
      const run = (args: string[]) => env.run([...args, '--project-dir', cwd, '--subsystem', 'custom'], { keyStore: undefined, clock: Date.now });
      write(join(cwd, 'answers.json'), answers);
      const plan = await run(planArgs);
      expect(plan.exitCode, plan.raw).toBe(0);
      write(join(cwd, 'plan'), plan.json);
      writeFileSync(join(cwd, 'approval'), sign(null, Buffer.from(plan.raw), human.privateKey).toString('base64'));
      const result = await run(record);
      expect(result.exitCode, result.raw).toBe(0);
      expect((await run(verify)).json).toMatchObject({ signed: true, records: 25 });
      writeFileSync(path, generateLedgerKeySecret());
      const next = await run(planArgs);
      expect(next.exitCode, next.raw).toBe(0);
      write(join(cwd, 'plan'), next.json);
      writeFileSync(join(cwd, 'approval'), sign(null, Buffer.from(next.raw), human.privateKey).toString('base64'));
      expect((await run(record)).exitCode).not.toBe(0);
    } finally { vi.unstubAllEnvs(); restore(); }
  });

  it('reads v1 chains as unsigned and refuses mixed writes', async () => {
    await new JsonlOperatorDecisionStore(audit()).append({
      kind: 'approval', outcome: 'approved', actor: { id: 'one', type: 'human', authentication: 'local' },
      reason: 'legacy answer', context: {}, classification: 'internal', correlation: { issue_id: '1' },
    });
    expect((await env.run(verify)).json).toMatchObject({ ok: true, signed: false });
    expect((await env.run(planArgs)).exitCode).toBe(6);
  });
});
