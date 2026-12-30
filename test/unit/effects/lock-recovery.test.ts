import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireDirectoryLock } from '../../../src/artifacts/prebuilt-build-lock.js';
import { inspectLedgerLock, recoverStaleLedgerLock } from '../../../src/effects/lock-recovery.js';
import { ensureLedgerDirectories } from '../../../src/effects/store.js';
import { lookupEffect } from '../../../src/effects/ledger.js';
import { verifyLedger } from '../../../src/effects/verify.js';
import { harness, type Harness } from './helpers.js';

let h: Harness;
beforeEach(() => { h = harness(); });
afterEach(() => { vi.restoreAllMocks(); h.cleanup(); });

// The real writer publishes its token, then exits without releasing the lease.
function abandonedLock(lock: string): void {
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { acquireDirectoryLock } from './src/artifacts/prebuilt-build-lock.ts';
    await acquireDirectoryLock(process.argv[1]);
  `, lock], { cwd: process.cwd(), timeout: 10_000, encoding: 'utf8' });
  expect(child.error).toBeUndefined();
  expect(child.status, child.stderr).toBe(0);
}

describe('effect ledger recovery uses the directory lock writer contract', () => {
  it.each(['writer-writer-a', 'role-hook', 'authorization-index'])('recovers an abandoned %s after authorization and records the recovery', async lock => {
    const ledger = h.ledger();
    await ensureLedgerDirectories(ledger.paths());
    abandonedLock(join(ledger.paths().locks, lock + '.lock'));
    expect(await inspectLedgerLock(ledger, lock)).toMatchObject({ state: 'dead' });
    expect(await recoverStaleLedgerLock(ledger, lock, { authorize: async () => false }))
      .toMatchObject({ outcome: 'not-authorized' });
    if (lock === 'role-hook') abandonedLock(join(ledger.paths().locks, lock + '.lock.recovery'));
    const recovered = await recoverStaleLedgerLock(ledger, lock, { authorize: async () => true });
    expect(recovered)
      .toMatchObject({ outcome: 'recovered', verification: { result: 'present' }, completed: { phase: 'completed' } });
    expect(await inspectLedgerLock(ledger, lock)).toMatchObject({ held: false, reason: 'not-held' });
    const stored = await lookupEffect(h.ledger(), recovered.effectId!);
    expect(stored).toMatchObject({ status: 'completed', exitCode: 0 });
    expect(stored.records.map(record => record.phase)).toEqual(['intent', 'completed']);
    expect(stored.records[1].recordHash).toBe(recovered.completed!.recordHash);
    expect(await verifyLedger(h.ledger())).toMatchObject({ ok: true, records: 2, failures: [] });
  });

  it.each(['writer-writer-a', 'authorization-index'])('requires approval to reclaim an unpublished %s', async lock => {
    const ledger = h.ledger();
    const dir = join(ledger.paths().locks, lock + '.lock');
    await ensureLedgerDirectories(ledger.paths());
    await mkdir(dir);
    const authorize = vi.fn(async () => true);
    expect(await recoverStaleLedgerLock(ledger, lock, { authorize })).toMatchObject({ outcome: 'refused' });
    expect(authorize).not.toHaveBeenCalled();
    const stale = new Date(Date.now() - 3000);
    await utimes(dir, stale, stale);
    expect(await recoverStaleLedgerLock(ledger, lock, { authorize: async () => false })).toMatchObject({ outcome: 'not-authorized' });
    expect(await recoverStaleLedgerLock(ledger, lock, { authorize })).toMatchObject({
      outcome: 'recovered', inspection: { reason: 'owner-missing' }, completed: { phase: 'completed' },
    });
    expect(await verifyLedger(ledger)).toMatchObject({ ok: true, records: 2 });
  });

  it('refuses a real live owner and a remote dead PID without probing the remote PID', async () => {
    const ledger = h.ledger();
    await ensureLedgerDirectories(ledger.paths());
    const lock = join(ledger.paths().locks, 'checkpoint.lock');
    const release = await acquireDirectoryLock(lock);
    const authorize = vi.fn(async () => true);
    expect(await recoverStaleLedgerLock(ledger, 'checkpoint', { authorize })).toMatchObject({ outcome: 'refused', inspection: { state: 'live' } });
    await release();
    await mkdir(lock);
    const token = `99999999:${randomUUID()}:${hostname()}-other`;
    await writeFile(join(lock, 'owner'), token, { mode: 0o600 });
    const kill = vi.spyOn(process, 'kill');
    expect(await recoverStaleLedgerLock(ledger, 'checkpoint', { authorize }))
      .toMatchObject({ outcome: 'refused', inspection: { state: 'unverifiable', reason: 'owner-other-host' } });
    expect(kill).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(await readFile(join(lock, 'owner'), 'utf8')).toBe(token);
  });

  it('leaves a role lock alone while automatic recovery owns its guard', async () => {
    const ledger = h.ledger();
    await ensureLedgerDirectories(ledger.paths());
    const lock = join(ledger.paths().locks, 'role-hook.lock');
    abandonedLock(lock);
    const release = await acquireDirectoryLock(lock + '.recovery');
    try {
      expect(await recoverStaleLedgerLock(ledger, 'role-hook', { authorize: async () => true }))
        .toMatchObject({ outcome: 'recovery-in-progress' });
      expect(await inspectLedgerLock(ledger, 'role-hook')).toMatchObject({ state: 'dead' });
    } finally { await release(); }
  });

  it('retains an owner replaced during authorization', async () => {
    const ledger = h.ledger();
    await ensureLedgerDirectories(ledger.paths());
    const lock = join(ledger.paths().locks, 'checkpoint.lock');
    abandonedLock(lock);
    const replacement = `99999999:${randomUUID()}:${hostname()}`;
    expect(await recoverStaleLedgerLock(ledger, 'checkpoint', { authorize: async () => {
      await writeFile(join(lock, 'owner'), replacement); return true;
    } })).toMatchObject({ outcome: 'refused' });
    expect(await readFile(join(lock, 'owner'), 'utf8')).toBe(replacement);
  });
});
