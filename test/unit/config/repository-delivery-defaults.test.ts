// Delivery defaults come from local Git metadata only (#4984).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { repositoryDeliveryDefaults } from '../../../src/config/repository-delivery-defaults.js';

let root: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 30_000 });
const commit = () => git('-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid',
  '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'synthetic');
const remoteHead = (remote: string, branch: string) => {
  git('remote', 'add', remote, '/synthetic/remote');
  git('symbolic-ref', `refs/remotes/${remote}/HEAD`, `refs/remotes/${remote}/${branch}`);
};
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'aiwg-delivery-defaults-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it('falls back to main outside a repository', () => {
  expect(repositoryDeliveryDefaults(root)).toEqual({ mode: 'feature-branch', default_branch: 'main', force_push_policy: 'never' });
});
it('uses the unborn branch when nothing is committed', () => {
  git('init', '-q', '--initial-branch=trunk');
  expect(repositoryDeliveryDefaults(root)).toMatchObject({ mode: 'feature-branch', default_branch: 'trunk' });
});
it.each(['main', 'master'])('prefers %s over the feature branch in use', branch => {
  git('init', '-q', `--initial-branch=${branch}`); commit(); git('checkout', '-q', '-b', 'topic');
  expect(repositoryDeliveryDefaults(root).default_branch).toBe(branch);
});
it('asks for pull requests when a remote exists, even without a recorded default branch', () => {
  git('init', '-q', '--initial-branch=master'); git('remote', 'add', 'origin', '/synthetic/remote');
  expect(repositoryDeliveryDefaults(root)).toMatchObject({ mode: 'pr-required', default_branch: 'master' });
});
it('reads the primary remote first, then any other', () => {
  git('init', '-q', '--initial-branch=master');
  remoteHead('mirror', 'release/next');
  expect(repositoryDeliveryDefaults(root, 'missing')).toMatchObject({ mode: 'pr-required', default_branch: 'release/next' });
  remoteHead('origin', 'trunk');
  expect(repositoryDeliveryDefaults(root).default_branch).toBe('trunk');
  expect(repositoryDeliveryDefaults(root, 'mirror').default_branch).toBe('release/next');
});
