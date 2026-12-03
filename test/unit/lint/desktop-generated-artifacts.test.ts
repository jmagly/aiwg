import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const script = path.resolve(import.meta.dirname, '../../../tools/lint/tracked-generated-artifacts.mjs');
let root: string, env: NodeJS.ProcessEnv;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-desktop-lint-'));
  const home = path.join(root, 'home');
  await mkdir(home);
  env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: path.dirname(root) };
  expect(spawnSync('git', ['init', '--quiet'], { cwd: root, env, timeout: 10_000 }).status).toBe(0);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it.each(['.worktreeinclude', '.claude/worktrees/session/file.txt', '.claude/launch.json'])(
  'rejects tracked Desktop local state %s', async file => {
    const destination = path.join(root, file);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, 'fixture');
    expect(spawnSync('git', ['add', '--force', file], { cwd: root, env, timeout: 10_000 }).status).toBe(0);
    const result = spawnSync(process.execPath, [script], { cwd: root, env, encoding: 'utf8', timeout: 10_000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(file);
  },
);

it('allows untracked Desktop local state', async () => {
  await writeFile(path.join(root, '.worktreeinclude'), 'fixture');
  const result = spawnSync(process.execPath, [script], { cwd: root, env, encoding: 'utf8', timeout: 10_000 });
  expect(result.status, result.stderr).toBe(0);
});
