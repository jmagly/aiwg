// Evidence paths and existing digest-named files fail closed on unsafe public metadata.
import { afterEach, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const state = vi.hoisted(() => ({ mode: '' }));
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, realpathSync: (path: string) => path.startsWith('/fixture') ? state.mode === 'alias' ? '/other' : path : actual.realpathSync(path),
    lstatSync: (path: string) => {
      if (path !== '/' && !path.startsWith('/fixture')) return actual.lstatSync(path);
      return { isSymbolicLink: () => state.mode === 'symlink', isDirectory: () => state.mode !== 'file',
        uid: path === '/fixture/evidence' ? state.mode === 'leaf-owner' ? 0 : 1001 : state.mode === 'foreign-owner' ? 2000 : 0,
        mode: (path === '/fixture/evidence' ? state.mode === 'leaf-mode' ? 0o755 : 0o700 : 0o755) | (state.mode === 'writable' ? 0o022 : 0) };
    } };
});
import { protectedDirectory, saveEvidence, hash } from '../../../tools/security/piv/qualification-evidence.mjs';
let directory: string | undefined;
afterEach(() => { state.mode = ''; if (directory) rmSync(directory, { recursive: true, force: true }); directory = undefined; });
it.each(['alias', 'symlink', 'file', 'foreign-owner', 'leaf-owner', 'leaf-mode', 'writable'])(
  'refuses %s evidence directory', mode => { state.mode = mode; expect(() => protectedDirectory('/fixture/evidence', 1001)).toThrow('PIV_DIRECTORY_UNSAFE'); });
it('accepts only canonical private owned evidence directories and protected ancestors', () => { expect(() => protectedDirectory('/fixture/evidence', 1001)).not.toThrow(); });
it.each(['symlink', 'mode', 'different-bytes'])('digest collision handling refuses %s', mode => {
  directory = mkdtempSync(join(tmpdir(), 'piv-evidence-')); const bytes = Buffer.from('public vector'), digest = hash(bytes), path = join(directory, digest.slice(7) + '.json');
  if (mode === 'symlink') { writeFileSync(join(directory, 'target'), bytes); symlinkSync('target', path); }
  else { writeFileSync(path, mode === 'different-bytes' ? 'other public bytes' : bytes, { mode: 0o600 }); if (mode === 'mode') chmodSync(path, 0o644); }
  expect(() => saveEvidence(directory!, bytes)).toThrow();
});
it('exclusive digest-named files can only be reused with identical bytes and private mode', () => {
  directory = mkdtempSync(join(tmpdir(), 'piv-evidence-')); const result = saveEvidence(directory, { public: true });
  expect(saveEvidence(directory, { public: true })).toEqual(result); expect(hash(readFileSync(result.path))).toBe(result.digest);
});
