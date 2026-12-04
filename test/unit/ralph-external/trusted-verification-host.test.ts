/** Real filesystem tests; confined-runner fakes exercise the verifier boundary.
 * @source @tools/ralph-external/lib/trusted-verification.mjs
 */
import { describe, expect, it } from 'vitest';
import { closeSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { WorktreeEscapeError, assertNoNestedMounts, assertRootIdentityUnchanged, assertWithinWorktree, pinRootIdentity, resolveWorktreeRoot, runProtectedCheck } from '../../../tools/ralph-external/lib/trusted-verification.mjs';
import { missingRequiredCapabilities, probeVerificationIsolationCapabilities } from '../../../tools/ralph-external/lib/verification-isolation.mjs';
import { roots, tmpWorktree, tmpOutside } from './trusted-verification-helper.js';

const liveIsolation = probeVerificationIsolationCapabilities({});
const hasLiveIsolation = ['systemd-unit', 'bwrap'].includes(liveIsolation.mode);

describe('B1: confinement is live-probed, never assumed', () => {
  // Backend probes own host qualification; injected-spawn tests cover all unavailable paths.
  const allRequiredEnforced = hasLiveIsolation && missingRequiredCapabilities(liveIsolation).length === 0;

  it('refuses to run a check at all when a required capability is not enforced and allowDegradedIsolation was not given (fail closed, never silently unconfined)', async context => {
    if (!hasLiveIsolation) { context.skip('no reachable isolation backend on this host'); return; }
    if (allRequiredEnforced) { context.skip('this host enforces every required capability; the refuse-by-default path is exercised on degraded hosts only'); return; }
    const worktree = tmpWorktree();
    const escapeTarget = path.join(homedir(), `.aiwg-b1-refused-${process.pid}.txt`);
    rmSync(escapeTarget, { force: true });
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    const outcome = runProtectedCheck({
      id: 'refused-by-default', command: '/bin/sh', args: ['-c', `echo should-not-run > ${JSON.stringify(escapeTarget)}`],
      worktreeRootReal, allowedCheckBinaries: ['/bin/sh'],
    });
    expect(outcome.classification).toBe('sandbox');
    expect(outcome.reason).toBe('ISOLATION_UNAVAILABLE');
    expect(existsSync(escapeTarget)).toBe(false);
    rmSync(escapeTarget, { force: true });
  }, 20000);

  it('on a degraded host, the legacy allowDegradedIsolation option still refuses', async context => {
    if (!hasLiveIsolation) { context.skip('no reachable isolation backend on this host'); return; }
    if (allRequiredEnforced) { context.skip('this host enforces every required capability; nothing to demonstrate here'); return; }
    const worktree = tmpWorktree();
    const escapeTarget = path.join(homedir(), `.aiwg-b1-degraded-allowed-${process.pid}.txt`);
    rmSync(escapeTarget, { force: true });
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    const outcome = runProtectedCheck({
      id: 'explicit-degraded', command: '/bin/sh', args: ['-c', `echo allowed-degraded > ${JSON.stringify(escapeTarget)}`],
      worktreeRootReal, allowedCheckBinaries: ['/bin/sh'], allowDegradedIsolation: true,
    });
    expect(outcome.classification).toBe('sandbox');
    expect(existsSync(escapeTarget)).toBe(false);
    expect(outcome.isolation.degraded.some(entry => entry.capability === 'writeConfinement')).toBe(true);
    rmSync(escapeTarget, { force: true });
  }, 20000);

  it('on a host that enforces every required capability, a check cannot write outside the worktree, and CAN write inside it', async context => {
    if (!allRequiredEnforced) { context.skip('this host does not enforce every required capability; the enforcing-host branch is exercised elsewhere'); return; }
    const worktree = tmpWorktree();
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    const escapeTarget = path.join(process.cwd(), `.aiwg-b1-enforced-${process.pid}.txt`);
    rmSync(escapeTarget, { force: true });
    const outsideOutcome = runProtectedCheck({
      id: 'write-outside', command: '/bin/sh', args: ['-c', `echo should-not-land > ${JSON.stringify(escapeTarget)}`],
      worktreeRootReal, allowedCheckBinaries: ['/bin/sh'],
    });
    expect(existsSync(escapeTarget)).toBe(false);
    expect(outsideOutcome.classification).not.toBe('passed');

    const insideOutcome = runProtectedCheck({
      id: 'write-inside', command: '/bin/sh', args: ['-c', 'echo fine > ok.txt && cat ok.txt'],
      worktreeRootReal, cwd: worktree, allowedCheckBinaries: ['/bin/sh'],
    });
    expect(insideOutcome.classification).toBe('passed');
    expect(insideOutcome.stdout).toContain('fine');
  }, 20000);

  it('always reports this host\'s degraded isolation capabilities explicitly on the result, never silently claiming full isolation', async context => {
    if (!hasLiveIsolation) { context.skip('no reachable isolation backend on this host'); return; }
    const worktree = tmpWorktree();
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    const outcome = runProtectedCheck({
      id: 'degraded-visible', command: '/bin/echo', args: ['ok'],
      worktreeRootReal, allowedCheckBinaries: ['/bin/echo'], allowDegradedIsolation: true,
    });
    expect(['systemd-unit', 'bwrap', 'degraded']).toContain(outcome.isolation.mode);
    // This is a reporting-shape assertion, not a claim about which specific
    // capabilities degrade on any given host: whatever the live probe found
    // degraded must show up here, unconditionally, never only on failure.
    expect(outcome.isolation.degraded).toEqual(liveIsolation.degraded);
  }, 20000);
});

describe('M3 (round 2): pinRootIdentity/assertRootIdentityUnchanged in isolation from B2 (the dedicated no-check-ran / external-race case)', () => {
  it('passes cleanly when nothing touches the root between pin and re-check', () => {
    const worktree = tmpWorktree();
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    const pinned = pinRootIdentity(worktreeRootReal);
    try {
      expect(() => assertRootIdentityUnchanged(pinned, worktreeRootReal)).not.toThrow();
    } finally {
      closeSync(pinned.fd);
    }
  });

  it('detects a root rename-and-replace with NO check in between (the scenario B2 cannot see because no cwd was ever pinned)', () => {
    const worktree = tmpWorktree();
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    const pinned = pinRootIdentity(worktreeRootReal);
    const swappedAway = `${worktree}-direct-swap-away`;
    roots.push(swappedAway);
    try {
      // Nothing resembling a "check" ran here at all -- this directly
      // exercises the dedicated root pin/re-check pair, independent of
      // `runProtectedCheck`'s own (B2) cwd pinning.
      renameSync(worktree, swappedAway);
      mkdirSync(worktree);
      expect(() => assertRootIdentityUnchanged(pinned, worktreeRootReal)).toThrow(WorktreeEscapeError);
      expect(() => assertRootIdentityUnchanged(pinned, worktreeRootReal)).toThrow(/swap-and-restore detected/);
    } finally {
      closeSync(pinned.fd);
    }
  });
});

describe('M2: mount-boundary crossing is refused (root-only: creating a bind mount needs privilege)', () => {
  it('refuses a worktree root that has a nested mount point underneath it (resolveWorktreeRoot itself detects it)', async context => {
    if (process.getuid?.() !== 0) { context.skip('requires root to create a bind mount for this probe'); return; }
    const worktree = tmpWorktree();
    const mounted = path.join(worktree, 'mounted-elsewhere');
    mkdirSync(mounted);
    const source = tmpOutside();
    const mount = spawnSync('mount', ['--bind', source, mounted], { timeout: 10000 });
    if (mount.status !== 0) { context.skip(`bind mount unavailable in this environment: ${String(mount.stderr)}`); return; }
    try {
      // CI fix (round 2): when bind-mounting succeeds (always true as
      // root), `resolveWorktreeRoot` ITSELF throws (via
      // `assertNoNestedMounts`) because the worktree now has a nested
      // mount point underneath it. The throw must be INSIDE this
      // `expect(...).toThrow(...)` — the previous version called
      // `resolveWorktreeRoot` above/outside the `expect`, so the throw
      // escaped uncaught and the privileged branch of this test always
      // failed instead of exercising the denial it meant to assert.
      expect(() => resolveWorktreeRoot(worktree)).toThrow(/nested mount/);
    } finally {
      spawnSync('umount', [mounted], { timeout: 10000 });
    }
  });

  it('refuses a path that crosses a mount boundary via st_dev, independent of the nested-mount check above (root-only)', async context => {
    if (process.getuid?.() !== 0) { context.skip('requires root to create a bind mount for this probe'); return; }
    const worktree = tmpWorktree();
    const mounted = path.join(worktree, 'mounted-elsewhere');
    mkdirSync(mounted);
    const source = tmpOutside();
    const mount = spawnSync('mount', ['--bind', source, mounted], { timeout: 10000 });
    if (mount.status !== 0) { context.skip(`bind mount unavailable in this environment: ${String(mount.stderr)}`); return; }
    try {
      // Bypass `resolveWorktreeRoot`'s nested-mount gate deliberately here
      // (tested above) to exercise the SEPARATE `st_dev`-mismatch check
      // inside `openPinnedWithinWorktree`/`assertWithinWorktree` on its
      // own — proving that mechanism independently denies the crossing,
      // not just the nested-mount pre-check.
      const worktreeRootReal = realpathSync(worktree);
      expect(() => assertWithinWorktree(worktreeRootReal, mounted)).toThrow(/different filesystem|mount/);
    } finally {
      spawnSync('umount', [mounted], { timeout: 10000 });
    }
  });
});

describe('#2889 conductor adjudication: mount table checks are decoded and fail closed', () => {
  const line = (mountPoint: string) => `36 25 0:32 / ${mountPoint} rw,relatime shared:1 - ext4 /dev/x rw`;
  it('detects a nested mount whose mount point the kernel octal-escaped', () => {
    const root = '/worker space';
    const mountinfo = [line('/'), line('/worker\\040space/mounted')].join('\n');
    expect(() => assertNoNestedMounts(root, { mountinfoText: mountinfo })).toThrow(/nested mount/);
  });
  it('decodes tab, newline and backslash escapes too', () => {
    for (const [raw, decoded] of [['\\011', '\t'], ['\\012', '\n'], ['\\134', '\\']]) {
      const root = `/w${decoded}x`;
      expect(() => assertNoNestedMounts(root, { mountinfoText: line(`/w${raw}x/m`) })).toThrow(/nested mount/);
    }
  });
  it('accepts a mount table with no mount under the root', () => {
    expect(() => assertNoNestedMounts('/worker space', { mountinfoText: [line('/'), line('/other\\040dir')].join('\n') })).not.toThrow();
  });
});
