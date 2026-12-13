// Verify installer shell entrypoints without network access or user-home writes.
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../../..');
const installer = path.join(repo, 'tools/install/install.sh');
const roots: string[] = [];
const nonBashShells = ['dash', 'sh'].filter(shell => {
  const probe = spawnSync(shell, ['-c', 'test -z "${BASH_VERSION:-}"'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
  return !probe.error && probe.status === 0;
});

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function runInstaller(shell: string, stdin: boolean) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-installer-shell-'));
  roots.push(root);
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'cwd');
  const bin = path.join(root, 'bin');
  const marker = path.join(root, 'external-command');
  for (const dir of [home, cwd, bin]) fs.mkdirSync(dir);
  // A broken guard must fail locally before it can clone or install anything.
  for (const command of ['git', 'curl', 'wget', 'sudo', 'npm']) {
    fs.writeFileSync(path.join(bin, command), '#!/bin/sh\nprintf attempted > "$INSTALLER_TEST_MARKER"\nexit 97\n', { mode: 0o755 });
  }
  const result = spawnSync(shell, stdin ? ['-s', '--', '--dry-run'] : [installer, '--dry-run'], {
    cwd, encoding: 'utf8', timeout: 10_000,
    input: stdin ? fs.readFileSync(installer, 'utf8') : undefined,
    env: { ...process.env, HOME: home, BASH_ENV: '/dev/null', ENV: '/dev/null',
      PATH: `${bin}${path.delimiter}${process.env.PATH}`, INSTALLER_TEST_MARKER: marker },
  });
  expect(result.error).toBeUndefined();
  expect(fs.readdirSync(home, { recursive: true })).toEqual([]);
  expect(fs.readdirSync(cwd, { recursive: true })).toEqual([]);
  expect(fs.existsSync(marker)).toBe(false);
  return result;
}

describe('installer shell safety (#4976)', () => {
  describe.each(nonBashShells.length ? nonBashShells : ['non-bash sh unavailable'])('%s', shell => {
    it.skipIf(!nonBashShells.length).each([false, true])('rejects before writes (stdin=%s)', stdin => {
      const result = runInstaller(shell, stdin);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/requires bash/i);
      expect(result.stderr).not.toMatch(/not found|illegal option|syntax error/i);
    });
  });

  it.each([false, true])('keeps bash dry-run working without writes (stdin=%s)', stdin => {
    const result = runInstaller('bash', stdin);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('AIWG installer dry run');
    expect(result.stderr).toBe('');
  });
});
