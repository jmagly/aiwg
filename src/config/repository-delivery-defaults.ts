// Infer delivery defaults from local Git metadata without contacting a remote.
import { boundedSpawnSync } from '../process/bounded-child-process.mjs';
import { helperEnvironment } from '../process/cli-command.mjs';

function git(projectDir: string, args: string[]): string {
  const result = boundedSpawnSync('git', ['-C', projectDir, ...args], 'quick', {
    env: helperEnvironment(), encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 ? result.stdout.trim() : '';
}

export function repositoryDeliveryDefaults(projectDir: string, primary = 'origin'): {
  mode: 'pr-required' | 'feature-branch'; default_branch: string; force_push_policy: 'never';
} {
  const remotes = git(projectDir, ['remote']).split(/\r?\n/).filter(Boolean);
  for (const remote of [...new Set([primary, ...remotes])].filter(name => remotes.includes(name))) {
    const head = git(projectDir, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]);
    if (head.startsWith(`${remote}/`)) return {
      mode: 'pr-required', default_branch: head.slice(remote.length + 1), force_push_policy: 'never',
    };
  }
  const branches = git(projectDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']).split(/\r?\n/);
  const branch = ['main', 'master'].find(name => branches.includes(name))
    || git(projectDir, ['symbolic-ref', '--quiet', '--short', 'HEAD']) || 'main';
  return { mode: remotes.length ? 'pr-required' : 'feature-branch', default_branch: branch, force_push_policy: 'never' };
}
