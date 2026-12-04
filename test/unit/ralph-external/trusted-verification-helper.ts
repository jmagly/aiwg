// Real filesystem fixtures shared by the trusted verification suites.
import { afterEach, type TestContext } from 'vitest';
import { mkdtempSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

// Test-only capability gate: production must still reject device mismatches.
export function fileDeviceSkipReason(directory: string, file: string, stat: (file: string) => { dev: number } = statSync) {
  const directoryDev = stat(directory).dev;
  const fileDev = stat(file).dev;
  return directoryDev === fileDev ? undefined
    : `host st_dev quirk: a fresh temp file reports dev ${fileDev}, but its directory reports dev ${directoryDev}; requires matching file/directory devices`;
}

export function tmpWorktree(context?: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'aiwg-trusted-verify-worktree-'));
  roots.push(root);
  if (context) {
    const probe = path.join(root, '.device-probe');
    writeFileSync(probe, 'probe');
    let reason: string | undefined;
    try { reason = fileDeviceSkipReason(root, probe); }
    finally { unlinkSync(probe); }
    if (reason) context.skip(reason);
  }
  return root;
}

export function tmpOutside() {
  const root = mkdtempSync(path.join(tmpdir(), 'aiwg-trusted-verify-outside-'));
  roots.push(root);
  return root;
}
/** A fake confined-spawn used by pure classification tests (B3): it never
 * shells out to systemd-run, so these tests run everywhere and fast, while
 * still exercising the exact classification code path `runProtectedCheck`
 * uses against a `runConfinedCheck`-shaped result. */
export function fakeConfinedRunner(responder: (opts: Record<string, unknown>) => Record<string, unknown>) {
  return (opts: Record<string, unknown>) => ({
    isolation: { mode: 'systemd-unit', degraded: [] },
    ...responder(opts),
  });
}
