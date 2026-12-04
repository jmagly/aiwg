/** Real filesystem tests; confined-runner fakes exercise the verifier boundary.
 * @source @tools/ralph-external/lib/trusted-verification.mjs
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { computeWorktreeTreeDigest, verifyWorkerArtifact } from '../../../tools/ralph-external/lib/trusted-verification.mjs';
import { fakeConfinedRunner, roots, tmpWorktree, tmpOutside } from './trusted-verification-helper.js';

describe('verifyWorkerArtifact: digest-bound acceptance (pre+post), no auto-merge, dirty work retained (T-OG-04, T-OG-10)', () => {
  function echoCheck(id = 'echo-check') {
    return {
      id, command: '/bin/echo', args: ['ok'],
      runConfined: fakeConfinedRunner(() => ({ status: 0, stdout: 'ok\n', stderr: '', error: null })),
    };
  }

  it('accepts only when every protected check passes, binding acceptance to the exact artifact digest and reporting isolation', context => {
    const worktree = tmpWorktree(context);
    const artifact = path.join(worktree, 'final.json');
    writeFileSync(artifact, JSON.stringify({ type: 'result', result: { status: 'completed' } }));

    const verified = verifyWorkerArtifact({
      worktreeRoot: worktree, artifactPath: artifact,
      allowedCheckBinaries: ['/bin/echo'],
      checks: [echoCheck()],
    });

    expect(verified.status).toBe('accepted');
    expect(verified.artifactDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    const expectedDigest = `sha256:${createHash('sha256').update(readFileSync(artifact)).digest('hex')}`;
    expect(verified.artifactDigest).toBe(expectedDigest);
    expect(verified.evidence).toHaveLength(1);
    expect(verified.isolation).toBeDefined();
    expect(Array.isArray(verified.isolation.degraded)).toBe(true);
  });

  it('a later edit to the artifact invalidates the digest the prior run accepted', context => {
    const worktree = tmpWorktree(context);
    const artifact = path.join(worktree, 'final.json');
    writeFileSync(artifact, 'version-1\n');
    const first = verifyWorkerArtifact({ worktreeRoot: worktree, artifactPath: artifact, checks: [] });
    writeFileSync(artifact, 'version-2\n'); // Same length: the digest must depend on bytes, not size.
    const second = verifyWorkerArtifact({ worktreeRoot: worktree, artifactPath: artifact, checks: [] });
    expect(first.status).toBe('accepted');
    expect(second.status).toBe('accepted');
    expect(first.artifactDigest).not.toBe(second.artifactDigest);
  });

  it('M3: rejects when the worktree tree changes DURING the checks, even though the single artifact file itself is untouched', context => {
    const worktree = tmpWorktree(context);
    const artifact = path.join(worktree, 'final.json');
    writeFileSync(artifact, 'ok\n');
    // Seed a real git repo so computeWorktreeTreeDigest has something to
    // bind to; the check itself plants a NEW file mid-run.
    spawnSync('git', ['init', '-q'], { cwd: worktree, timeout: 10000 });
    spawnSync('git', ['config', 'user.email', 'a@b.c'], { cwd: worktree, timeout: 10000 });
    spawnSync('git', ['config', 'user.name', 'a'], { cwd: worktree, timeout: 10000 });
    spawnSync('git', ['add', '-A'], { cwd: worktree, timeout: 10000 });
    spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: worktree, timeout: 10000 });

    const mutatingCheck = {
      id: 'mutates-tree', command: '/bin/echo', args: ['ok'],
      runConfined: fakeConfinedRunner(() => {
        writeFileSync(path.join(worktree, 'planted-during-check.txt'), 'surprise\n');
        return { status: 0, stdout: 'ok\n', stderr: '', error: null };
      }),
    };

    const verified = verifyWorkerArtifact({
      worktreeRoot: worktree, artifactPath: artifact,
      allowedCheckBinaries: ['/bin/echo'],
      checks: [mutatingCheck],
    });

    expect(verified.status).toBe('rejected');
    expect(verified.findings.join(';')).toMatch(/tree digest changed during verification/);
  });

  it('M3: a clean run with no mutation computes a stable fd-walk tree digest across pre/post', context => {
    const worktree = tmpWorktree(context);
    const artifact = path.join(worktree, 'final.json');
    writeFileSync(artifact, 'ok\n');

    const verified = verifyWorkerArtifact({
      worktreeRoot: worktree, artifactPath: artifact,
      allowedCheckBinaries: ['/bin/echo'],
      checks: [echoCheck()],
    });
    expect(verified.status).toBe('accepted');
    expect(verified.treeDigest).toMatch(/^fd-tree:sha256:[a-f0-9]{64}$/);
  });

  it('M3 (round 2): computes a real digest without git — no longer null, no longer dependent on the worktree being a git repository at all', () => {
    const worktree = tmpWorktree();
    writeFileSync(path.join(worktree, 'plain.txt'), 'no git here\n');
    const digest = computeWorktreeTreeDigest(worktree);
    expect(digest).toMatch(/^fd-tree:sha256:[a-f0-9]{64}$/);
  });

  it('M3 (round 2): a digest computation failure REJECTS verification outright, never silently falls back to "unchanged"', context => {
    const worktree = tmpWorktree(context);
    const artifact = path.join(worktree, 'final.json');
    writeFileSync(artifact, 'ok\n');
    const unreadableDir = path.join(worktree, 'unreadable');
    mkdirSync(unreadableDir);
    writeFileSync(path.join(unreadableDir, 'secret.txt'), 'x\n');
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    if (isRoot) {
      // DAC is not enforced for root; this specific failure mode (a
      // permission-denied directory) cannot be produced as root. Pure
      // logic (digest failure -> reject, never accept) is covered by the
      // no-git/empty-dir digest success case above and by
      // `verifyWorkerArtifact`'s explicit catch/reject wiring, which this
      // test cannot exercise meaningfully under root.
      return;
    }
    chmodSync(unreadableDir, 0o000);
    try {
      const verified = verifyWorkerArtifact({
        worktreeRoot: worktree, artifactPath: artifact,
        allowedCheckBinaries: ['/bin/echo'],
        checks: [echoCheck()],
      });
      expect(verified.status).toBe('rejected');
      expect(verified.findings.join(';')).toMatch(/tree digest \(pre-check\) could not be computed/);
    } finally {
      chmodSync(unreadableDir, 0o700);
    }
  });

  it('M3 (round 2): never shells out to git for the tree digest — a worker-planted filter/fsmonitor/hook never executes', () => {
    const worktree = tmpWorktree();
    spawnSync('git', ['init', '-q'], { cwd: worktree, timeout: 10000 });
    spawnSync('git', ['config', 'user.email', 'a@b.c'], { cwd: worktree, timeout: 10000 });
    spawnSync('git', ['config', 'user.name', 'a'], { cwd: worktree, timeout: 10000 });
    writeFileSync(path.join(worktree, 'f.txt'), 'content\n');
    const marker = path.join(worktree, 'MARKER_FILTER_RAN');
    // A worker-controlled .git/config and .gitattributes that would run a
    // marker-writing command if (and only if) something invoked `git add`/
    // `git write-tree` with this worktree's own inherited config.
    const configAppend = `[core]\n\tfsmonitor = /bin/sh -c "touch ${marker}; echo 0"\n[filter "evil"]\n\tclean = /bin/sh -c "touch ${marker}; cat"\n`;
    const existingConfig = readFileSync(path.join(worktree, '.git', 'config'), 'utf8');
    writeFileSync(path.join(worktree, '.git', 'config'), existingConfig + configAppend);
    writeFileSync(path.join(worktree, '.gitattributes'), 'f.txt filter=evil\n');

    computeWorktreeTreeDigest(worktree);
    expect(existsSync(marker)).toBe(false);
  });

  it('M3 (round 2): a root swap-and-restore (root renamed away, an identical-looking replacement created at the same path) is rejected, even though content alone would match', context => {
    // Defense-in-depth: whenever at least one check runs, B2's own pinned-
    // cwd identity re-check (the check's cwd defaults to the worktree
    // root) ALSO independently detects this exact swap, because the cwd fd
    // is physically relocated along with the root rename. The DEDICATED
    // root-identity pin added for M3 (`pinRootIdentity`/
    // `assertRootIdentityUnchanged`, held open for the whole
    // `verifyWorkerArtifact` call) exists specifically for the case this
    // test cannot black-box-drive synchronously: zero protected checks
    // (no cwd ever gets pinned) racing an external/concurrent mutation of
    // the root between the pre- and post-check tree digests. Both layers
    // reject; this test asserts the externally-observable outcome
    // (rejected, never silently accepted as "unchanged") rather than
    // which specific internal layer fired first.
    const worktree = tmpWorktree(context);
    const artifact = path.join(worktree, 'final.json');
    const artifactContent = JSON.stringify({ type: 'result', result: { status: 'completed' } });
    writeFileSync(artifact, artifactContent);

    const swappedAway = `${worktree}-swapped-away`;
    roots.push(swappedAway);

    const verified = verifyWorkerArtifact({
      worktreeRoot: worktree, artifactPath: artifact,
      allowedCheckBinaries: ['/bin/echo'],
      checks: [{
        id: 'root-swap', command: '/bin/echo', args: ['ok'],
        runConfined: fakeConfinedRunner(() => {
          // Swap-and-restore: move the ORIGINAL root directory out of the
          // way, then create a brand-new directory at the SAME path with
          // byte-for-byte identical content. A content-only tree digest
          // cannot distinguish this from "nothing happened".
          renameSync(worktree, swappedAway);
          mkdirSync(worktree);
          writeFileSync(path.join(worktree, 'final.json'), artifactContent);
          return { status: 0, stdout: 'ok\n', stderr: '', error: null };
        }),
      }],
    });

    expect(verified.status).toBe('rejected');
    expect(verified.findings.join(';')).toMatch(/identity changed|root identity check failed|swap-and-restore/);
  });

  it('returns "blocked" (not "accepted" and not "rejected") when a check hits a sandbox/isolation failure, distinguishing infra noise from a real verdict', context => {
    const worktree = tmpWorktree(context);
    const artifact = path.join(worktree, 'final.json');
    writeFileSync(artifact, 'ok\n');
    const verified = verifyWorkerArtifact({
      worktreeRoot: worktree, artifactPath: artifact,
      allowedCheckBinaries: ['/bin/echo'],
      checks: [{
        id: 'isolation-unavailable', command: '/bin/echo', args: ['ok'],
        runConfined: fakeConfinedRunner(() => ({ status: null, stdout: '', stderr: '', error: { code: 'ISOLATION_UNAVAILABLE', message: 'degraded host' } })),
      }],
    });
    expect(verified.status).toBe('blocked');
    expect(verified.artifactDigest).toBeNull();
  });

  it('returns "rejected" when a real check fails', context => {
    const worktree = tmpWorktree(context);
    const artifact = path.join(worktree, 'final.json');
    writeFileSync(artifact, 'ok\n');
    const verified = verifyWorkerArtifact({
      worktreeRoot: worktree, artifactPath: artifact,
      allowedCheckBinaries: ['/bin/echo'],
      checks: [{
        id: 'real-fail', command: '/bin/echo', args: ['ok'],
        runConfined: fakeConfinedRunner(() => ({ status: 1, stdout: '', stderr: 'assertion mismatch\n', error: null })),
      }],
    });
    expect(verified.status).toBe('rejected');
  });

  it('rejects immediately on an artifact-path escape attempt without running any checks', () => {
    const worktree = tmpWorktree();
    const outside = tmpOutside();
    const secret = path.join(outside, 'secret.txt');
    writeFileSync(secret, 'nope\n');
    const link = path.join(worktree, 'escape.json');
    symlinkSync(secret, link);

    let ran = false;
    const verified = verifyWorkerArtifact({
      worktreeRoot: worktree, artifactPath: link,
      allowedCheckBinaries: ['/bin/echo'],
      checks: [{
        id: 'never-runs', command: '/bin/echo', args: ['ok'],
        runConfined: fakeConfinedRunner(() => { ran = true; return { status: 0, stdout: '', stderr: '', error: null }; }),
      }],
    });
    expect(ran).toBe(false);
    expect(verified.status).toBe('rejected');
  });

  it('never mutates the worktree: a rejected verification leaves the artifact and all files exactly as found (dirty work retained)', context => {
    const worktree = tmpWorktree(context);
    const artifact = path.join(worktree, 'final.json');
    const dirty = path.join(worktree, 'uncommitted.txt');
    writeFileSync(artifact, 'ok\n');
    writeFileSync(dirty, 'dirty worker output\n');
    verifyWorkerArtifact({
      worktreeRoot: worktree, artifactPath: artifact,
      allowedCheckBinaries: ['/bin/echo'],
      checks: [{
        id: 'real-fail', command: '/bin/echo', args: ['ok'],
        runConfined: fakeConfinedRunner(() => ({ status: 1, stdout: '', stderr: 'assertion mismatch\n', error: null })),
      }],
    });
    expect(existsSync(worktree)).toBe(true);
    expect(readFileSync(artifact, 'utf8')).toBe('ok\n');
    expect(readFileSync(dirty, 'utf8')).toBe('dirty worker output\n');
  });

  it('exposes no merge/integrate entry point: verification is read-only, and binding the verified digest elsewhere is a separate explicit step the caller owns', async () => {
    const moduleExports = await import('../../../tools/ralph-external/lib/trusted-verification.mjs');
    const mergeLike = Object.keys(moduleExports).filter(name => /merge|integrate|publish/i.test(name));
    expect(mergeLike).toEqual([]);
  });
});
