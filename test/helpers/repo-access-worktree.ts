// Build a real local git worktree without hooks, user config, or a working-tree commit.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { childTempEnv } from './child-temp-env.mjs';

export function repoAccessWorktree(repo: string, worktree: string): void {
  mkdirSync(repo, { recursive: true });
  const env = {
    ...childTempEnv(), PATH: process.env.PATH, HOME: dirname(repo), GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  const git = (args: string[], input?: string) => execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args,
  ], { env, encoding: 'utf8', timeout: 10_000, input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  git(['init', '-q', '--template=', repo]);
  const tree = git(['-C', repo, 'write-tree']);
  const commit = git(['-C', repo, 'commit-tree', tree], 'synthetic worktree base\n');
  git(['-C', repo, 'update-ref', 'HEAD', commit]);
  git(['-C', repo, 'worktree', 'add', '--detach', worktree, 'HEAD']);
}
