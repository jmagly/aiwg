// Qualification checkpoint sinks cannot inherit Git redirections; ordinary sessions retain their environment.
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitRefCheckpointSink } from '../../../src/effects/checkpoint-sinks.js';
import { withQualificationEnvironment, qualificationGitEnvironment } from '../../../src/effects/qualification-environment.js';
const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });
it.each(['GIT_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_COUNT', 'GIT_FUTURE_OVERRIDE'])(
  'scrubs %s from every real checkpoint Git child', async name => {
    const root = mkdtempSync(join(tmpdir(), 'piv-git-')); roots.push(root);
    const repo = join(root, 'workspace'), outside = join(root, 'outside'); mkdirSync(repo); mkdirSync(outside);
    const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    execFileSync('/usr/bin/git', ['-c', 'init.templateDir=', 'init', '-q', repo], { env, timeout: 10_000 });
    vi.stubEnv(name, name === 'GIT_CONFIG_COUNT' ? '1' : outside);
    await withQualificationEnvironment(root, async () => {
      expect(qualificationGitEnvironment()).not.toHaveProperty(name === 'GIT_CONFIG_COUNT' ? 'GIT_CONFIG_COUNT' : name);
      const sink = gitRefCheckpointSink({ repoDir: repo, subsystem: 'custom' });
      await sink.publish({ sequence: 1, publicVector: 'qualification' } as any);
      expect(await sink.latest({} as any)).toMatchObject({ sequence: 1 });
    });
    expect(existsSync(join(repo, '.git/refs/aiwg/effects/custom/checkpoint'))).toBe(true);
    expect(readdirSync(outside)).toEqual([]);
  });
it('keeps file-key and other ordinary sessions unchanged outside qualification scope', () => {
  const env = { GIT_DIR: '/ordinary/worktree', CUSTOM_SETTING: 'kept' };
  expect(qualificationGitEnvironment(env)).toBe(env);
});
