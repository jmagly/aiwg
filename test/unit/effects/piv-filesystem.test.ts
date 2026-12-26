// Real directory operations exercise path/mode refusals and birth-time identity across replacement.
import { afterEach, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { protectedDirectory } from '../../../tools/security/piv/qualification-evidence.mjs';
import { directoryIdentity, sameFilesystemIdentity } from '../../../src/effects/host-registry/identity.mjs';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
const roots: string[] = [];
const root = () => { const path = mkdtempSync(join(tmpdir(), 'piv-real-fs-')); roots.push(path); return path; };
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { force: true, recursive: true }); });
it('refuses a real symlinked ancestor', () => {
  const parent = root(); mkdirSync(join(parent, 'actual'), { mode: 0o700 }); mkdirSync(join(parent, 'actual/leaf'), { mode: 0o700 });
  symlinkSync('actual', join(parent, 'alias'));
  expect(() => protectedDirectory(join(parent, 'alias/leaf'), process.getuid())).toThrow('PIV_DIRECTORY_UNSAFE');
});
it('refuses a real 0755 leaf', () => {
  const path = root(); chmodSync(path, 0o755);
  expect(() => protectedDirectory(path, process.getuid())).toThrow('PIV_DIRECTORY_UNSAFE');
});
it('real delete/recreate identities preserve birth time so a reused inode cannot regain authority', () => {
  const parent = root(), path = join(parent, 'workspace'); mkdirSync(path, { mode: 0o700 });
  // Supply only volume metadata: directoryIdentity, open/fstat/lstat and all directory operations are real.
  const previous = runtime.volume;
  runtime.volume = () => ({ filesystemUuid: '12345678-1234-4234-8234-123456789abc', filesystemProfile: 'linux-ext4-v1' });
  const context = { home: parent, uid: process.getuid(), allowTmpfs: true, platformPaths: { runtimeDirectory: parent, keychain: parent } };
  try {
    const before = directoryIdentity(path, context); rmSync(path, { recursive: true }); mkdirSync(path, { mode: 0o700 });
    const after = directoryIdentity(path, context);
    expect(before.birthtimeNs).not.toBe(after.birthtimeNs);
    expect(sameFilesystemIdentity(before, after)).toBe(false);
    // Also exercise the reused-inode case on filesystems whose allocator chose a new inode here.
    expect(sameFilesystemIdentity({ ...before, inode: after.inode }, after)).toBe(false);
  } finally { runtime.volume = previous; }
});
