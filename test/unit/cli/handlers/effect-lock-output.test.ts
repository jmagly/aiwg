/**
 * `aiwg effect` CLI integration tests (#2720). Every case runs the real
 * handler against a temporary project whose artifact root is a separate
 * temporary directory, with an in-memory key store and checkpoint sink.
 * Offline only.
 */
import { createPrivateKey } from 'node:crypto';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEffectHandler, effectUsage, EFFECT_SUBCOMMANDS } from '../../../../src/cli/handlers/effect.js';
import {
  containsRestrictedMaterial,
  payloadDigest,
} from '../../../../src/effects/index.js';

import { env, files, fileTarget, fileIdentity, setupEffectEnv } from './effect-test-helpers.js';
beforeEach(setupEffectEnv);
afterEach(() => rmSync(env.root, { recursive: true, force: true }));

describe('aiwg effect recover-lock', () => {
  const lockDir = (name: string) => join(env.ledgerDir(), 'locks', `${name}.lock`);
  function plantLock(name: string, owner: string, mtime?: Date): void {
    mkdirSync(lockDir(name), { recursive: true });
    writeFileSync(join(lockDir(name), 'owner'), `${owner}\n`, { mode: 0o600 });
    if (mtime) utimesSync(join(lockDir(name), 'owner'), mtime, mtime);
  }
  function deadPid(): number {
    const child = spawnSync(process.execPath, ['-e', ''], { timeout: 20_000 });
    return child.pid!;
  }
  const seed = async () => {
    const { target } = fileTarget('out/seed.md', 'seed\n');
    expect((await env.run(['record', ...fileIdentity(target), '--payload-digest', payloadDigest('seed')])).exitCode).toBe(0);
  };

  it('EFF-CLI-19 a stale writer lock blocks writes until an authorized recovery removes it and records it', async () => {
    await seed();
    plantLock('writer-cli', `${deadPid()}:${randomUUID()}:${hostname()}`);
    const { target } = fileTarget('out/next.md', 'next\n');
    const blocked = await env.run(['record', ...fileIdentity(target), '--payload-digest', payloadDigest('next')], { lockTimeoutMs: 200 });
    expect(blocked.exitCode).toBe(1);
    expect(blocked.json.error.reason).toBe('lock-timeout');

    const inspect = await env.run(['recover-lock']);
    expect(inspect.json).toMatchObject({ schema: 'aiwg.effect.locks.v1', locks: [{ lock: 'writer-cli', state: 'dead', reason: 'owner-dead' }] });

    const unauthorized = await env.run(['recover-lock', '--lock', 'writer-cli']);
    expect(unauthorized.exitCode).toBe(2);
    expect(unauthorized.json.error.reason).toBe('authorization-required');
    expect(existsSync(lockDir('writer-cli'))).toBe(true);

    const recovered = await env.run(['recover-lock', '--lock', 'writer-cli', '--authorize']);
    expect(recovered.exitCode).toBe(0);
    expect(recovered.json).toMatchObject({ schema: 'aiwg.effect.lock-recovery.v1', outcome: 'recovered', verification: { result: 'present' } });
    expect(existsSync(lockDir('writer-cli'))).toBe(false);
    const lookup = await env.run(['lookup', recovered.json.effectId]);
    expect(lookup.exitCode).toBe(0);
    expect(lookup.json.kind).toBe('x.aiwg.ledger-lock-recovery');
    expect(recovered.raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);

    expect((await env.run(['record', ...fileIdentity(target), '--payload-digest', payloadDigest('next')])).exitCode).toBe(0);
    expect((await env.run(['verify'])).exitCode).toBe(0);
    expect((await env.run(['recover-lock', '--lock', 'writer-cli', '--authorize'])).exitCode).toBe(3);
  });

  it('EFF-CLI-20 refuses a live owner (5) and an unverifiable owner (4) and removes nothing', async () => {
    await seed();
    plantLock('checkpoint', `${process.pid}:${randomUUID()}:${hostname()}`);
    const live = await env.run(['recover-lock', '--lock', 'checkpoint', '--authorize']);
    expect(live.exitCode).toBe(5);
    expect(live.json).toMatchObject({ outcome: 'refused', inspection: { state: 'live', reason: 'owner-live' } });
    expect(existsSync(lockDir('checkpoint'))).toBe(true);

    plantLock('keyring', 'not-a-lock-owner');
    const malformed = await env.run(['recover-lock', '--lock', 'keyring', '--authorize']);
    expect(malformed.exitCode).toBe(4);
    expect(malformed.json.inspection).toMatchObject({ state: 'unverifiable', reason: 'owner-malformed' });
    expect(existsSync(lockDir('keyring'))).toBe(true);

    expect((await env.run(['recover-lock', '--lock', '../escape', '--authorize'])).exitCode).toBe(2);
  });

  it.skipIf(process.platform !== 'linux')('EFF-CLI-21 refuses a PID reused by a process that started after the lock', async () => {
    await seed();
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    try {
      await once(child, 'spawn');
      plantLock('writer-other', `${child.pid}:${randomUUID()}:${hostname()}`, new Date(Date.now() - 3_600_000));
      const result = await env.run(['recover-lock', '--lock', 'writer-other', '--authorize']);
      expect(result.exitCode).toBe(5);
      expect(result.json.inspection).toMatchObject({ state: 'reused', reason: 'owner-pid-reused' });
      expect(existsSync(lockDir('writer-other'))).toBe(true);
    } finally { child.kill('SIGKILL'); }
  });
});

describe('aiwg effect output', () => {
  it('EFF-CLI-22 every JSON output parses, carries a schema, and contains no key material, tokens or vault locators', async () => {
    const { target } = fileTarget('out/canary.md', 'canary\n');
    const body = join(env.root, 'body.md');
    writeFileSync(body, 'CANARY token ghp_abcdefghijklmnop1234 vault://kv/ledger\n');
    await env.run(['keys', 'init']);
    await env.run(['id', ...fileIdentity(target)]);
    await env.run(['intent', '--kind', 'tracker.comment', '--target', 'gitea:example/repo#5', '--issue', '5', '--payload-file', body]);
    const recorded = await env.run(['record', ...fileIdentity(target), '--payload-file', body]);
    await env.run(['lookup', recorded.json.effectId]);
    await env.run(['reconcile', recorded.json.effectId]);
    await env.run(['checkpoint']);
    await env.run(['verify']);
    await env.run(['kinds']);
    await env.run(['keys', 'list']);
    await env.run(['keys', 'rotate']);
    await env.run(['recover-lock']);
    await env.run(['record', '--kind', 'tracker.comment', '--target', 'gitea:example/repo#5', '--issue', '5', '--context', '{"note":"ghp_abcdefghijklmnop1234"}', '--payload-file', body]);
    await env.run(['frobnicate']);

    const secrets: string[] = [];
    for (const store of env.stores.values()) {
      const secret = await store.loadSecret();
      if (!secret) continue;
      const key = createPrivateKey({ key: Buffer.from(secret, 'base64'), format: 'der', type: 'pkcs8' });
      const der = key.export({ format: 'der', type: 'pkcs8' }) as Buffer;
      secrets.push(secret, der.toString('hex'), der.subarray(-32).toString('hex'), key.export({ format: 'pem', type: 'pkcs8' }).toString());
    }
    expect(secrets.length).toBeGreaterThan(0);
    expect(env.outputs.length).toBeGreaterThan(10);
    for (const raw of env.outputs) {
      const json = JSON.parse(raw);
      expect(typeof json.schema, raw.slice(0, 80)).toBe('string');
      expect(typeof json.exitCode).toBe('number');
      for (const secret of secrets) expect(raw).not.toContain(secret);
      expect(raw).not.toMatch(/PRIVATE KEY|MC4CAQAwBQYDK2Vw|vault:\/\/|CANARY/);
      expect(containsRestrictedMaterial(raw)).toBe(false);
    }
    for (const file of files(env.artifacts)) expect(readFileSync(file, 'utf8')).not.toMatch(/CANARY|ghp_|PRIVATE KEY/);
  });

  it('EFF-CLI-23 help lists every subcommand and exit code', async () => {
    const help = await createEffectHandler().help!({ args: [], rawArgs: ['effect'], cwd: env.project, frameworkRoot: process.cwd() });
    for (const sub of EFFECT_SUBCOMMANDS) expect(help.message).toContain(`aiwg effect ${sub}`);
    expect(help.message).toBe(effectUsage());
    for (const meaning of [
      '0 present or recorded', '1 internal error', '2 usage error', '3 absent',
      '4 unknown', '5 conflict', '6 integrity failure', '7 artifact root unavailable',
    ]) expect(help.message).toContain(meaning);
  });
});
