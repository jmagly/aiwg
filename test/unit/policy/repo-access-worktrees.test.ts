import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkRepoAccess, findRepoEntry, loadRepoAccessManifest, REPO_ACCESS_ACTIONS } from '../../../src/policy/repo-access.js';
import { repoAccessWorktree } from '../../helpers/repo-access-worktree.js';
import { validateWorkspaceConfig } from '../../../src/config/aiwg-config.js';
import { repoAccessHandler } from '../../../src/cli/handlers/repo-access.js';
import { checkRoleAction } from '../../../src/roles/action.js';
import { verifyRoleBundle } from '../../../src/roles/bundle.js';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';

let root: string;
let repo: string;
let work: string;
async function manifest(worktrees?: unknown, allowed: readonly string[] = ['read', 'write']) {
  await mkdir(join(repo, '.aiwg'), { recursive: true });
  await writeFile(join(repo, '.aiwg/aiwg.config'), JSON.stringify({
    workspace: { name: 'fixture' }, repos: [{ name: 'listed', path: '.', allowed, worktrees }],
  }));
  return loadRepoAccessManifest(repo);
}
beforeEach(async () => {
  vi.stubEnv('AIWG_WORKSPACE', '');
  vi.stubEnv('AIWG_ARTIFACTS_PATH', '');
  root = await mkdtemp(join(tmpdir(), 'repo-access-worktree-'));
  repo = join(root, 'repo'); work = join(root, 'worker');
  repoAccessWorktree(repo, work);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe('linked worktree access (#5038)', () => {
  it('keeps the signed role path ceiling when repository access allows worktree writes', async () => {
    await manifest();
    // Role YAML uses a bare directory prefix to represent the docs/ subtree.
    const yaml = JSON.stringify({ apiVersion: 'ops.aiwg.io/v1', kind: 'OpsRole', metadata: { name: 'docs-writer' },
      spec: { description: 'Write documentation only', tools: { allow: ['Write'] }, blast_radius_ceiling: 'medium',
        gates: { required_for: [] }, audit: { level: 'standard' }, restrictions: { allowed_paths: ['docs'] } } });
    const signed = await signedRoleFixture('docs-writer', undefined, yaml, false, root);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const role = await verifyRoleBundle(signed.ledger, signed.bundle, signed.assignment);
      const before = structuredClone(role);
      // A broad brief ensures the role itself supplies the narrower path ceiling.
      const brief = { allowedPaths: ['**'], forbiddenPaths: [] };
      for (const path of ['docs/a.md', 'src/a.ts']) {
        const args = ['check', '--path', join(work, path), '--action', 'write'];
        expect((await repoAccessHandler.execute({ args, rawArgs: ['repo-access', ...args], cwd: work, frameworkRoot: root })).exitCode).toBe(0);
        expect(log.mock.calls.some(([line]) => line === `ALLOW write ${join(work, path)}`)).toBe(true);
      }
      expect(await checkRoleAction(work, role, { tool: 'Write', paths: ['docs/a.md'], blastRadius: 'medium' }, brief))
        .toMatchObject({ decision: 'allow' });
      expect(await checkRoleAction(work, role, { tool: 'Write', paths: ['src/a.ts'], blastRadius: 'medium' }, brief))
        .toEqual({ decision: 'deny', reason: 'Role \'docs-writer\': path outside role or brief; missing grant: path "src/a.ts" in the role' });
      expect(role).toEqual(before);
      expect(signed.grant.tier).toBe('standard');
    } finally { log.mockRestore(); signed.h.cleanup(); }
  });

  it('inherits read/write, reports the member, and discovers its manifest from a worker tree', async () => {
    const m = await manifest();
    expect(loadRepoAccessManifest(work).path).toBe(m.path);
    for (const action of ['read', 'write'] as const) {
      expect(checkRepoAccess(m, join(work, 'new/nested/file'), action)).toMatchObject({
        allowed: true, matchedRepo: { name: 'listed' }, reason: `repo 'listed' (worktree ${work}) allows ${action}`,
      });
    }
    await writeFile(join(work, 'existing'), 'test');
    expect(findRepoEntry(m, join(work, 'existing'))?.name).toBe('listed');
  });

  it.each(REPO_ACCESS_ACTIONS)('inherits the main allowed list for %s', async action => {
    expect(checkRepoAccess(await manifest(undefined, [action]), work, action).allowed).toBe(true);
    if (action !== 'read') expect(checkRepoAccess(await manifest(undefined, ['read']), work, action).allowed).toBe(false);
  });

  it.each([{ restriction: 'none' }, { restriction: ['read'] }, { restriction: [] }])('honors worktree restriction $restriction without restricting the main checkout', async ({ restriction }) => {
    const m = await manifest(restriction);
    expect(checkRepoAccess(m, work, 'write').allowed).toBe(false);
    expect(checkRepoAccess(m, work, 'read').allowed).toBe(Array.isArray(restriction) && restriction.includes('read'));
    expect(checkRepoAccess(m, repo, 'write').allowed).toBe(true);
  });

  it.each(['all', ['teleport'], 1])('rejects malformed worktree restrictions %j in both loaders', async restriction => {
    await expect(manifest(restriction)).rejects.toThrow('worktrees');
    expect(validateWorkspaceConfig({ name: 'fixture' }, [{ name: 'repo', path: '.', allowed: ['read'], worktrees: restriction }])).not.toEqual([]);
  });

  it('denies a forged gitdir file without a back-link', async () => {
    const fake = join(root, 'forged'); await mkdir(fake);
    await writeFile(join(fake, '.git'), await readFile(join(work, '.git')));
    expect(checkRepoAccess(await manifest(), fake, 'write')).toMatchObject({ allowed: false, matchedRepo: null });
  });

  it.each(['gitdir', 'commondir'])('denies missing or malformed %s metadata', async field => {
    const marker = await readFile(join(work, '.git'), 'utf8');
    const admin = resolve(work, marker.trim().slice('gitdir: '.length));
    const m = await manifest();
    await writeFile(join(admin, field), '../wrong\n');
    expect(checkRepoAccess(m, work, 'write').allowed).toBe(false);
    await rm(join(admin, field));
    expect(checkRepoAccess(m, work, 'read').allowed).toBe(false);
  });

  it('denies a worktree of an unlisted repository', async () => {
    const other = join(root, 'other-worker'); repoAccessWorktree(join(root, 'other'), other);
    expect(checkRepoAccess(await manifest(), other, 'write')).toMatchObject({ allowed: false, matchedRepo: null });
  });

  it('resolves worktree and member aliases and denies symlink escapes for new files', async () => {
    const m = await manifest();
    const alias = join(root, 'alias'); await symlink(work, alias);
    expect(checkRepoAccess(m, join(alias, 'new'), 'write').allowed).toBe(true);
    await symlink(repo, join(root, 'repo-alias')); m.repos[0].path = join(root, 'repo-alias');
    expect(checkRepoAccess(m, work, 'write').allowed).toBe(true);
    const outside = join(root, 'outside'); await mkdir(outside);
    await symlink(outside, join(repo, 'escape'));
    expect(checkRepoAccess(m, join(repo, 'escape/new/file'), 'write').allowed).toBe(false);
    await symlink(join(root, 'missing'), join(repo, 'dangling'));
    expect(checkRepoAccess(m, join(repo, 'dangling/new'), 'write').allowed).toBe(false);
  });
});
