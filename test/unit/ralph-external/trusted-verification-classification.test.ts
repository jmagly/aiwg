/** Real filesystem tests; confined-runner fakes exercise the verifier boundary.
 * @source @tools/ralph-external/lib/trusted-verification.mjs
 */
import { describe, expect, it } from 'vitest';
import { ProtectedCheckViolationError, resolveWorktreeRoot, runProtectedCheck } from '../../../tools/ralph-external/lib/trusted-verification.mjs';
import { fakeConfinedRunner, tmpWorktree } from './trusted-verification-helper.js';

describe('B3: sandbox classification comes only from spawn-level errno or isolation status, never from check output text', () => {
  it('a check that fakes "EPERM" in its own stderr with a real failing exit is classified "failed", never downgraded to "sandbox"/"blocked"', () => {
    const worktree = tmpWorktree();
    const outcome = runProtectedCheck({
      id: 'fake-eperm', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: fakeConfinedRunner(() => ({ status: 1, stdout: '', stderr: 'EPERM fake\n', error: null })),
    });
    expect(outcome.classification).toBe('failed');
  });

  it('a check that fakes "EROFS" in stdout with a real failing exit is classified "failed"', () => {
    const worktree = tmpWorktree();
    const outcome = runProtectedCheck({
      id: 'fake-erofs', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: fakeConfinedRunner(() => ({ status: 1, stdout: 'EROFS fake\n', stderr: '', error: null })),
    });
    expect(outcome.classification).toBe('failed');
  });

  it('exit 0 with EPERM-shaped text in output is "passed" (output content is never inspected either way)', () => {
    const worktree = tmpWorktree();
    const outcome = runProtectedCheck({
      id: 'noisy-pass', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: fakeConfinedRunner(() => ({ status: 0, stdout: 'warning: EPERM seen earlier but recovered\n', stderr: '', error: null })),
    });
    expect(outcome.classification).toBe('passed');
  });

  it('classifies a spawn-level EPERM errno as "sandbox", never "failed"', () => {
    const worktree = tmpWorktree();
    const outcome = runProtectedCheck({
      id: 'build', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: fakeConfinedRunner(() => ({ status: null, stdout: '', stderr: '', error: { code: 'EPERM', message: 'eperm' } })),
    });
    expect(outcome).toMatchObject({ classification: 'sandbox', ok: false, reason: 'EPERM' });
  });

  it('classifies a spawn-level EROFS errno as "sandbox", never "failed"', () => {
    const worktree = tmpWorktree();
    const outcome = runProtectedCheck({
      id: 'build', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: fakeConfinedRunner(() => ({ status: null, stdout: '', stderr: '', error: { code: 'EROFS', message: 'erofs' } })),
    });
    expect(outcome).toMatchObject({ classification: 'sandbox', ok: false, reason: 'EROFS' });
  });

  it('classifies isolation-unavailable (confinement required but not present, not allowed-degraded) as "sandbox"', () => {
    const worktree = tmpWorktree();
    const outcome = runProtectedCheck({
      id: 'build', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: fakeConfinedRunner(() => ({ status: null, stdout: '', stderr: '', error: { code: 'ISOLATION_UNAVAILABLE', message: 'no systemd user manager' } })),
    });
    expect(outcome).toMatchObject({ classification: 'sandbox', reason: 'ISOLATION_UNAVAILABLE' });
  });

  it('classifies a timeout distinctly', () => {
    const worktree = tmpWorktree();
    const outcome = runProtectedCheck({
      id: 'build', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: fakeConfinedRunner(() => ({ status: null, stdout: '', stderr: '', error: { code: 'ETIMEDOUT', message: 'timed out' } })),
    });
    expect(outcome.classification).toBe('timeout');
  });

  it('classifies an ordinary non-zero exit with no special errno as a real "failed" check', () => {
    const worktree = tmpWorktree();
    const outcome = runProtectedCheck({
      id: 'build', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: fakeConfinedRunner(() => ({ status: 7, stdout: '', stderr: 'assertion mismatch\n', error: null })),
    });
    expect(outcome).toMatchObject({ classification: 'failed', ok: false });
  });

  it('classifies exit 0 as "passed" and always attaches the isolation diagnostic, even on a clean pass', () => {
    const worktree = tmpWorktree();
    const outcome = runProtectedCheck({
      id: 'build', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/echo'],
      runConfined: fakeConfinedRunner(() => ({ status: 0, stdout: 'ok\n', stderr: '', error: null })),
    });
    expect(outcome).toMatchObject({ classification: 'passed', ok: true });
    expect(outcome.isolation).toEqual({ mode: 'systemd-unit', degraded: [] });
  });

  it('refuses to run a check whose binary is not allowlisted before ever invoking the confined spawn', () => {
    const worktree = tmpWorktree();
    let invoked = false;
    expect(() => runProtectedCheck({
      id: 'never-runs', command: '/bin/echo', worktreeRootReal: resolveWorktreeRoot(worktree),
      allowedCheckBinaries: ['/bin/false'], // /bin/echo is not in this list
      runConfined: fakeConfinedRunner(() => { invoked = true; return { status: 0, stdout: '', stderr: '', error: null }; }),
    })).toThrow(ProtectedCheckViolationError);
    expect(invoked).toBe(false);
  });
});
