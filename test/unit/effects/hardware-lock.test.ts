// Real protected fixture lock contention, unsafe ancestors and replacement; no devices.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, chmodSync, readdirSync, renameSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { acquireHardwareLock } from '../../../src/effects/hardware-lock.js';
let home: string, restore: () => void;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'piv-lock-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); mkdirSync(join(home, '.config/aiwg/security'), { mode: 0o700, recursive: true }); });
afterEach(() => { restore(); rmSync(home, { recursive: true, force: true }); });
it('busy refuses immediately; another device is independent; release permits a fresh operation', () => {
  const release = acquireHardwareLock('123'); expect(() => acquireHardwareLock('123')).toThrow('HARDWARE_DEVICE_BUSY');
  expect(() => acquireHardwareLock('000123')).toThrow('HARDWARE_DEVICE_BUSY');
  acquireHardwareLock('456')(); release(); release(); acquireHardwareLock('123')();
});
it('unsafe protected directory refuses', () => {
  chmodSync(join(home, '.config/aiwg/security'), 0o755);
  expect(() => acquireHardwareLock('123')).toThrow('REGISTRY_DIRECTORY_MODE');
});
it('does not remove a replaced lock', () => {
  const release = acquireHardwareLock('123'), security = join(home, '.config/aiwg/security');
  const path = join(security, readdirSync(security)[0]); renameSync(path, path + '.old'); writeFileSync(path, '{}', { mode: 0o600 });
  expect(release).toThrow('HARDWARE_LOCK_CHANGED');
});
it('records pid/start time, refuses a live owner and reclaims a different incarnation only', () => {
  const release = acquireHardwareLock('123');
  const owner = JSON.parse(readFileSync(release.path, 'utf8'));
  expect(owner.pid).toBe(process.pid); expect(owner.startTime).toMatch(/^[0-9]+$/);
  expect(() => acquireHardwareLock('123')).toThrow('HARDWARE_DEVICE_BUSY');
  // Same PID, different start time proves that the recorded incarnation is gone.
  writeFileSync(release.path, JSON.stringify({ ...owner, startTime: String(BigInt(owner.startTime) + 1n) }), { mode: 0o600 });
  const successor = acquireHardwareLock('123');
  expect(() => release()).toThrow('HARDWARE_LOCK_CHANGED'); successor();
});
it('does not reclaim uncertain owner data or a foreign-host lease', () => {
  const release = acquireHardwareLock('123'), bytes = readFileSync(release.path, 'utf8'), owner = JSON.parse(bytes);
  for (const data of ['{}', JSON.stringify({ ...owner, host: 'another-host' })]) {
    writeFileSync(release.path, data); expect(() => acquireHardwareLock('123')).toThrow('REGISTRY_LOCK_UNCERTAIN');
  }
  writeFileSync(release.path, bytes); release();
});

it.each(['Z', 'X'])('R6 reclaims a recorded %s owner with the same PID and incarnation', status => {
  const release = acquireHardwareLock('123'), read = runtime.fs.readFileSync;
  const owner = JSON.parse(readFileSync(release.path, 'utf8'));
  const stat = readFileSync(`/proc/${owner.pid}/stat`, 'utf8'), boundary = stat.lastIndexOf(') ');
  runtime.fs.readFileSync = (path: any, ...args: any[]) => String(path) === `/proc/${owner.pid}/stat`
    ? stat.slice(0, boundary + 2) + status + stat.slice(boundary + 3) : read(path, ...args);
  let successor;
  try {
    // kill(pid, 0) still succeeds and startTime/bootId match: only R6 proves abandonment.
    successor = acquireHardwareLock('123');
    expect(successor.owned()).toBe(true); expect(release.owned()).toBe(false);
  } finally {
    runtime.fs.readFileSync = read;
    expect(() => release()).toThrow('HARDWARE_LOCK_CHANGED'); successor?.();
  }
});
