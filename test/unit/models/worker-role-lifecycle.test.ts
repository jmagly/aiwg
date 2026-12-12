// Launch failure and abandoned-launch cleanup, with synthetic env bytes only.
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, mkdir, readdir, rm, symlink } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discardRoleArguments, leaseRoleArguments, withRoleArgumentCleanup, roleLaunchPrefix } from '../../../tools/ralph-external/lib/worker-role-lifecycle.mjs';
import { roleSignalForwarder, roleExitStatus, roleSignalExitCode } from '../../../tools/ralph-external/lib/worker-role-signals.mjs';
const roots: string[] = [];
afterEach(async () => { vi.useRealTimers(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function file() { const root = await mkdtemp(join(tmpdir(), 'role-lease-')); roots.push(root); const path = join(root, 'args'); await writeFile(path, 'API_KEY\0synthetic'); return path; }
describe('role argument lifecycle', () => {
  it('removes an unused prepared launch after the startup lease, including when the launcher never runs', async () => {
    const path = await file(); vi.useFakeTimers(); leaseRoleArguments(path); leaseRoleArguments(path);
    await vi.advanceTimersByTimeAsync(59999); expect(existsSync(path)).toBe(true);
    await vi.advanceTimersByTimeAsync(1); expect(existsSync(path)).toBe(false); discardRoleArguments(path); discardRoleArguments(undefined);
  });
  it('cleans synchronous/asynchronous launch refusals, thrown preparations and failed/closed transport children', async () => {
    for (const launch of [() => ({ launched: false }), () => Promise.resolve({ launched: false }),
      () => { throw new Error('failed'); }, () => Promise.reject(new Error('failed'))]) {
      const path = await file(); await Promise.resolve().then(() => withRoleArgumentCleanup({ argumentPath: path }, launch)).catch(() => {});
      expect(existsSync(path)).toBe(false);
    }
    for (const event of ['error','close']) {
      const path = await file(), child = new EventEmitter();
      withRoleArgumentCleanup({ argumentPath: path }, () => ({ launched: true, child })); child.emit(event);
      expect(existsSync(path)).toBe(false);
    }
    const path = await file(); withRoleArgumentCleanup({ argumentPath: path }, () => ({ launched: true }));
    expect(existsSync(path)).toBe(true); discardRoleArguments(path);
  });
  it('reaps dead-owner socket directories but preserves live/reused identity distinctions and symlinks', async () => {
    const path = await file(), root = join(path, '..');
    const tick = readFileSync(`/proc/${process.pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')[19];
    const dead = `aiwg-role-host-2147483647-1-stale`, reused = `aiwg-role-host-${process.pid}-0-stale`, live = `aiwg-role-host-${process.pid}-${tick}-live`;
    for (const name of [dead, reused, live, 'ordinary']) await mkdir(join(root, name));
    await writeFile(join(root, dead, 'decision.sock'), 'stale');
    await symlink(join(root, 'ordinary'), join(root, 'aiwg-role-host-2147483646-1-link'));
    expect(roleLaunchPrefix(root)).toContain(`aiwg-role-host-${process.pid}-${tick}-`);
    expect(await readdir(root)).toEqual(['aiwg-role-host-2147483646-1-link', live, 'args', 'ordinary'].sort());
  });
});
describe('owned bwrap signal forwarding', () => {
  it('signals only the pinned command below the owned reaper and refuses ambiguous, exited or recycled processes', () => {
    const child = { pid: 10, exitCode: null, signalCode: null }, kill = vi.fn();
    const identify = vi.fn((pid: number) => ({ start: String(pid), parent: pid - 1 }));
    const read = (path: string) => path.includes('/10/') ? '11 ' : '12 ';
    const forward = roleSignalForwarder(child, { identify, read, kill }); expect(forward('SIGTERM')).toBe(true); expect(kill).toHaveBeenCalledWith(12, 'SIGTERM');
    child.exitCode = 0 as any; expect(forward('SIGTERM')).toBe(false); child.exitCode = null;
    identify.mockImplementation(() => ({ start: 'reused', parent: 0 })); expect(forward('SIGTERM')).toBe(false);
    expect(roleSignalForwarder(child, { identify: () => { throw new Error('gone'); } })('SIGINT')).toBe(false);
    expect(roleSignalForwarder(child, { identify: pid => ({ start: String(pid), parent: pid - 1 }), read: () => '11 12', kill })('SIGHUP')).toBe(false);
  });
  it('accepts only bounded exit status and distinguishes exit 143 from SIGTERM', () => {
    for (const status of [{ code: 23, signal: null }, { code: null, signal: 'SIGTERM' }]) expect(roleExitStatus({ roleProcessExit: status })).toEqual(status);
    for (const value of [undefined, {}, { roleProcessExit: null }, { roleProcessExit: { code: 999, signal: null } },
      { roleProcessExit: { code: null, signal: 'malicious' } }, { roleProcessExit: { code: 1, signal: null, extra: true } }]) expect(roleExitStatus(value)).toBeUndefined();
    expect(roleSignalExitCode('SIGTERM')).toBe(143);
  });
});
