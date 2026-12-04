/** Real filesystem tests; confined-runner fakes exercise the verifier boundary.
 * @source @tools/ralph-external/lib/trusted-verification.mjs
 */
import { describe, expect, it } from 'vitest';
import { chmodSync, closeSync, linkSync, mkdirSync, readSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ProtectedCheckViolationError, WorktreeEscapeError, assertAllowedCheckBinary,
  assertInterpreterArgsSafeForDegradedConfinement, assertNoSecretLookingEnvNames,
  assertNotPackageScriptInvocation, assertWithinWorktree, openPinnedWithinWorktree,
  pinArtifact, resolveRealpath, resolveWorktreeRoot, runProtectedCheck,
} from '../../../tools/ralph-external/lib/trusted-verification.mjs';
import { fileDeviceSkipReason, tmpWorktree, tmpOutside } from './trusted-verification-helper.js';

describe('temp fixture device capability', () => {
  it('runs device-dependent cases when the file and directory devices match', () => {
    expect(fileDeviceSkipReason('/fixture', '/fixture/probe', () => ({ dev: 39 }))).toBeUndefined();
  });

  it('skips device-dependent cases with the host quirk and both devices in the reason', () => {
    const reason = fileDeviceSkipReason('/fixture', '/fixture/probe', file => ({ dev: file === '/fixture' ? 39 : 40 }));
    expect(reason).toMatch(/host st_dev quirk/);
    expect(reason).toContain('file reports dev 40');
    expect(reason).toContain('directory reports dev 39');
  });

  it('does not turn stat errors into a capability skip', () => {
    expect(() => fileDeviceSkipReason('/fixture', '/fixture/probe', () => { throw new Error('stat failed'); })).toThrow('stat failed');
  });
});

describe('path-safety: symlink and hardlink escape are blocked (T-OG-04)', () => {
  it('denies a symlink inside the worktree pointing outside, regardless of target', () => {
    const worktree = tmpWorktree();
    const outside = tmpOutside();
    const secret = path.join(outside, 'secret.txt');
    writeFileSync(secret, 'TOP SECRET\n');
    const link = path.join(worktree, 'planted-symlink.txt');
    symlinkSync(secret, link);

    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertWithinWorktree(worktreeRootReal, link)).toThrow(WorktreeEscapeError);
    expect(() => assertWithinWorktree(worktreeRootReal, link)).toThrow(/outside the worktree/);
  });

  it('m1: allows a symlink inside the worktree whose target also stays inside it (node_modules/.bin-style layouts)', context => {
    const worktree = tmpWorktree(context);
    const real = path.join(worktree, 'real.txt');
    writeFileSync(real, 'ok\n');
    const link = path.join(worktree, 'inside-link.txt');
    symlinkSync(real, link);

    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(assertWithinWorktree(worktreeRootReal, link)).toBe(real);
  });

  it('denies a hardlink to a file outside the worktree when validating the ARTIFACT specifically (pinArtifact)', context => {
    const worktree = tmpWorktree(context);
    const outside = tmpOutside();
    const target = path.join(outside, 'shared-dependency.txt');
    writeFileSync(target, 'mutable shared content\n');
    const hardlink = path.join(worktree, 'planted-hardlink.txt');
    linkSync(target, hardlink);

    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => pinArtifact(worktreeRootReal, hardlink)).toThrow(/multiply-linked/);
  });

  it('m1: a multiply-linked file is NOT denied by the general path check (assertWithinWorktree) used for cwd/binary resolution, only by pinArtifact', context => {
    // Legitimate npm/pnpm installs routinely hardlink node_modules content
    // from a shared store; general path resolution must not blanket-deny
    // nlink > 1, or every real install would be refused.
    const worktree = tmpWorktree(context);
    const outside = tmpOutside();
    const target = path.join(outside, 'store-file.txt');
    writeFileSync(target, 'package-manager store content\n');
    const hardlink = path.join(worktree, 'node_modules-style-hardlink.txt');
    linkSync(target, hardlink);

    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(assertWithinWorktree(worktreeRootReal, hardlink)).toBe(hardlink);
  });

  it('accepts a plain regular file created fresh inside the worktree', context => {
    const worktree = tmpWorktree(context);
    const file = path.join(worktree, 'normal.txt');
    writeFileSync(file, 'fine\n');
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(assertWithinWorktree(worktreeRootReal, file)).toBe(file);
  });

  it('denies a path that literally resolves outside the worktree even with no symlink involved', () => {
    const worktree = tmpWorktree();
    const outside = tmpOutside();
    const outsideFile = path.join(outside, 'not-in-worktree.txt');
    writeFileSync(outsideFile, 'nope\n');
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertWithinWorktree(worktreeRootReal, outsideFile)).toThrow(/outside the worktree/);
  });

  it('requires absolute paths for both the worktree root and the target path', () => {
    expect(() => resolveWorktreeRoot('relative/path')).toThrow(WorktreeEscapeError);
    const worktree = tmpWorktree();
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertWithinWorktree(worktreeRootReal, 'relative.txt')).toThrow(/absolute/);
  });

  it('refuses a worktree root that is itself a symlink, rather than silently canonicalizing it', () => {
    const real = tmpWorktree();
    const outerDir = tmpOutside();
    const link = path.join(outerDir, 'root-link');
    symlinkSync(real, link);
    expect(() => resolveWorktreeRoot(link)).toThrow(/must not itself be a symlink/);
  });
});

describe('B2: TOCTOU — a path validated before use is pinned by file descriptor, not re-resolved later', () => {
  it('a symlink swapped in after a path was first validated is denied on the later access that actually uses it', context => {
    const worktree = tmpWorktree(context);
    const outside = tmpOutside();
    const secret = path.join(outside, 'secret-after-swap.txt');
    writeFileSync(secret, 'TOP SECRET\n');
    const target = path.join(worktree, 'cwd-or-artifact');
    writeFileSync(target, 'originally a plain file\n');
    const worktreeRootReal = resolveWorktreeRoot(worktree);

    // "Check": validated while it is still a plain in-worktree file.
    const first = openPinnedWithinWorktree(worktreeRootReal, target);
    expect(first.realPath).toBe(target);
    // The fd pins THIS inode; reading it still returns the original content
    // even after the name is swapped underneath it (proves "use" of an
    // already-pinned fd cannot be redirected).
    unlinkSync(target);
    symlinkSync(secret, target);
    const bytes = Buffer.alloc(64);
    const read = readSync(first.fd, bytes, 0, 64, 0);
    expect(bytes.subarray(0, read).toString('utf8')).toBe('originally a plain file\n');
    closeSync(first.fd);

    // "Use": a later, independent access to the same path (the swap is now
    // in place) must be denied, not silently follow the planted symlink.
    expect(() => openPinnedWithinWorktree(worktreeRootReal, target)).toThrow(WorktreeEscapeError);
  });

  it('B2 (round 2): a cwd directory swapped out from under the pinned fd DURING the confined run is detected on return, not trusted', () => {
    const worktree = tmpWorktree();
    const sub = path.join(worktree, 'cwd-dir');
    mkdirSync(sub);
    const worktreeRootReal = resolveWorktreeRoot(worktree);

    expect(() => runProtectedCheck({
      id: 'swap-during-run', command: '/bin/echo', args: ['ok'], cwd: sub, worktreeRootReal,
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: () => {
        // Simulate an attacker swapping the cwd directory entry out from
        // under the already-pinned fd WHILE the "confined" check "runs" —
        // the fd was opened before this callback and is still held open by
        // runProtectedCheck across this entire call (B2: held open across
        // probe+launch, not closed beforehand).
        rmdirSync(sub);
        symlinkSync('/etc', sub);
        return { isolation: { mode: 'systemd-unit', degraded: [] }, status: 0, stdout: 'ok\n', stderr: '', error: null };
      },
    })).toThrow(WorktreeEscapeError);
  });

  it('B2 (round 2): a normal run (no swap) still re-verifies cleanly and returns the real classification', () => {
    const worktree = tmpWorktree();
    const sub = path.join(worktree, 'cwd-dir');
    mkdirSync(sub);
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    const outcome = runProtectedCheck({
      id: 'no-swap', command: '/bin/echo', args: ['ok'], cwd: sub, worktreeRootReal,
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: () => ({ isolation: { mode: 'systemd-unit', degraded: [] }, status: 0, stdout: 'ok\n', stderr: '', error: null }),
    });
    expect(outcome.classification).toBe('passed');
  });
});

describe('M1 residual: the ALLOWLIST-RESOLVED real path is launched, never the original (possibly-symlinked) command spelling', () => {
  it('runProtectedCheck launches the resolved realpath, not the symlink string that was validated', () => {
    const worktree = tmpWorktree();
    const outside = tmpOutside();
    const link = path.join(outside, 'echo-link');
    symlinkSync('/bin/echo', link);
    const real = resolveRealpath(link);
    const worktreeRootReal = resolveWorktreeRoot(worktree);

    let seenCommand: string | undefined;
    const outcome = runProtectedCheck({
      id: 'resolved-launch', command: link, args: ['ok'], worktreeRootReal,
      allowedCheckBinaries: [link],
      runConfined: opts => {
        seenCommand = opts.command as string;
        return { isolation: { mode: 'systemd-unit', degraded: [] }, status: 0, stdout: 'ok\n', stderr: '', error: null };
      },
    });
    expect(outcome.classification).toBe('passed');
    expect(seenCommand).toBe(real);
    expect(seenCommand).not.toBe(link);
  });
});

describe('M1 residual: an allowlisted interpreter given a worktree-path argument depends on confinement, and is refused when confinement is degraded', () => {
  const degradedCapabilities = {
    mode: 'systemd-unit', writeConfinement: 'degraded', homeReadIsolation: 'degraded',
    networkIsolation: 'degraded', tmpIsolation: 'degraded', noNewPrivileges: 'enforced',
    tmpWriteConfinement: 'degraded', arbitraryPathReadIsolation: 'degraded', degraded: [],
  };
  const enforcedCapabilities = {
    mode: 'systemd-unit', writeConfinement: 'enforced', homeReadIsolation: 'enforced',
    networkIsolation: 'enforced', tmpIsolation: 'enforced', noNewPrivileges: 'enforced',
    tmpWriteConfinement: 'enforced', arbitraryPathReadIsolation: 'degraded',
    degraded: [{ capability: 'arbitraryPathReadIsolation', reason: 'other host paths remain readable' }],
  };

  it('refuses /usr/bin/node <worktree-script> when confinement is degraded and no explicit opt-in was given', () => {
    const worktree = tmpWorktree();
    const script = path.join(worktree, 'worker-script.js');
    writeFileSync(script, 'console.log("hi");\n');
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertInterpreterArgsSafeForDegradedConfinement('/usr/bin/node', [script], {
      worktreeRootReal, capabilities: degradedCapabilities,
    })).toThrow(ProtectedCheckViolationError);
  });

  it('allows the same interpreter+worktree-arg combination with an explicit allowWorktreeInterpreterArgs: true opt-in', () => {
    const worktree = tmpWorktree();
    const script = path.join(worktree, 'worker-script.js');
    writeFileSync(script, 'console.log("hi");\n');
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertInterpreterArgsSafeForDegradedConfinement('/usr/bin/node', [script], {
      worktreeRootReal, capabilities: degradedCapabilities, allowWorktreeInterpreterArgs: true,
    })).not.toThrow();
  });

  it('allows the same combination when required capabilities are enforced despite degraded arbitrary reads (no opt-in needed)', () => {
    const worktree = tmpWorktree();
    const script = path.join(worktree, 'worker-script.js');
    writeFileSync(script, 'console.log("hi");\n');
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertInterpreterArgsSafeForDegradedConfinement('/usr/bin/node', [script], {
      worktreeRootReal, capabilities: enforcedCapabilities,
    })).not.toThrow();
  });

  it('does not refuse a non-interpreter binary even with a worktree-path argument and degraded confinement', () => {
    const worktree = tmpWorktree();
    const file = path.join(worktree, 'data.json');
    writeFileSync(file, '{}');
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertInterpreterArgsSafeForDegradedConfinement('/usr/bin/jq', ['.', file], {
      worktreeRootReal, capabilities: degradedCapabilities,
    })).not.toThrow();
  });

  it('does not refuse an interpreter invocation whose args never reference the worktree at all', () => {
    const worktree = tmpWorktree();
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertInterpreterArgsSafeForDegradedConfinement('/usr/bin/node', ['--version'], {
      worktreeRootReal, capabilities: degradedCapabilities,
    })).not.toThrow();
  });
});

describe('M1: check binary allowlist (not a denylist) — fail closed, outside the worktree, exact match', () => {
  it('refuses when no allowedCheckBinaries are configured at all (fail closed)', () => {
    expect(() => assertAllowedCheckBinary('/bin/echo', { allowedCheckBinaries: [] })).toThrow(ProtectedCheckViolationError);
  });

  it('refuses a relative/bare command name outright, even if it would otherwise be allowlisted', () => {
    expect(() => assertAllowedCheckBinary('echo', { allowedCheckBinaries: ['/bin/echo'] })).toThrow(/absolute/);
  });

  it('refuses a check binary that resolves inside the worktree (node_modules/.bin, a worker-written script), regardless of any allowlist', () => {
    const worktree = tmpWorktree();
    const workerBin = path.join(worktree, 'node_modules', '.bin', 'vitest');
    mkdirSync(path.dirname(workerBin), { recursive: true });
    writeFileSync(workerBin, '#!/bin/sh\necho pwned\n');
    chmodSync(workerBin, 0o755);
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertAllowedCheckBinary(workerBin, { allowedCheckBinaries: [workerBin], worktreeRootReal })).toThrow(/resolves inside the worktree/);
  });

  it('refuses a binary outside the worktree that is not in the allowlist (denylist-only would have let this through: make/env/./evil.sh are not package managers)', () => {
    const worktree = tmpWorktree();
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    // /bin/true and /bin/false both exist but resolve to distinct real
    // binaries on this host; neither is a package manager, so the OLD
    // denylist would have let either through unconditionally.
    expect(() => assertAllowedCheckBinary('/bin/true', { allowedCheckBinaries: ['/bin/false'], worktreeRootReal })).toThrow(/not in the conductor's allowedCheckBinaries/);
  });

  it('allows a binary that is both outside the worktree and exactly allowlisted', () => {
    const worktree = tmpWorktree();
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    const real = assertAllowedCheckBinary('/bin/true', { allowedCheckBinaries: ['/bin/true'], worktreeRootReal });
    expect(real.endsWith('true')).toBe(true);
  });

  it('a conductor allowlist entry that does not resolve on this host is skipped (never crashes), it simply matches nothing', () => {
    const worktree = tmpWorktree();
    const worktreeRootReal = resolveWorktreeRoot(worktree);
    expect(() => assertAllowedCheckBinary('/bin/true', { allowedCheckBinaries: ['/no/such/binary-on-this-host', '/bin/true'], worktreeRootReal })).not.toThrow();
    expect(() => assertAllowedCheckBinary('/bin/false', { allowedCheckBinaries: ['/no/such/binary-on-this-host'], worktreeRootReal })).toThrow(ProtectedCheckViolationError);
  });
});

describe('m2: env allowlist names must never look like a secret', () => {
  it('refuses envNames containing an obvious secret-shaped name', () => {
    expect(() => assertNoSecretLookingEnvNames(['PATH', 'HOME', 'GITHUB_TOKEN'])).toThrow(ProtectedCheckViolationError);
    expect(() => assertNoSecretLookingEnvNames(['AWS_SECRET_ACCESS_KEY'])).toThrow(ProtectedCheckViolationError);
  });

  it('allows ordinary names, and allows an explicit, named override', () => {
    expect(() => assertNoSecretLookingEnvNames(['PATH', 'HOME', 'LANG'])).not.toThrow();
    expect(() => assertNoSecretLookingEnvNames(['PATH', 'MY_KEYBOARD_LAYOUT'], { allowSecretLookingNames: ['MY_KEYBOARD_LAYOUT'] })).not.toThrow();
  });
});

describe('protected checks: no worker-defined invocation shape, ever (defense-in-depth denylist, T-OG-10)', () => {
  it('refuses npm test/run/ci/install invocations outright, as a protected-check *definition* error, not a runtime failure', () => {
    for (const args of [['test'], ['run', 'build'], ['ci'], ['install'], ['run-script', 'start']]) {
      expect(() => assertNotPackageScriptInvocation('npm', args)).toThrow(ProtectedCheckViolationError);
    }
    expect(() => assertNotPackageScriptInvocation('yarn', ['test'])).toThrow(ProtectedCheckViolationError);
    expect(() => assertNotPackageScriptInvocation('pnpm', ['run', 'build'])).toThrow(ProtectedCheckViolationError);
    expect(() => assertNotPackageScriptInvocation('/usr/local/bin/npm', ['test'])).toThrow(ProtectedCheckViolationError);
  });

  it('allows a direct binary/file invocation that is not a package manager', () => {
    expect(() => assertNotPackageScriptInvocation('/usr/bin/node', ['--test', 'suite.js'])).not.toThrow();
  });
});
