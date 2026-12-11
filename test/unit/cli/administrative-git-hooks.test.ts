// Real native-confirmation grants, synthetic keys, and temporary HOME only.
import { chmod, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHookInstaller } from '../../../src/cli/git-hooks.js';
import { prepareGitHookInstallation } from '../../../src/cli/git-hook-plan.js';
import { writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import { adminConsumerFixture, nativeAdminApproval } from '../../helpers/admin-consumers.js';
import type { HitlAction } from '../../../src/policy/hitl-types.js';
import * as hookPlan from '../../../src/cli/git-hook-plan.js';
import * as adminPlan from '../../../src/policy/admin-plan.js';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture(enabled = true, threshold = 1) {
  const f = await adminConsumerFixture(roots, enabled);
  if (enabled) {
    f.config.authorization!.hitl!.tiers!.administrative!.categories = ['admin.hooks.install'];
    f.config.authorization!.hitl!.tiers!.administrative!.threshold = threshold;
    await writeAiwgConfig(f.project, f.config);
  }
  await mkdir(join(f.project, '.git'));
  return { ...f, installer: new GitHookInstaller(f.project), hook: join(f.project, '.git/hooks/pre-commit') };
}
async function review(installer: GitHookInstaller, options = {}) {
  let result!: { action: HitlAction; inputDigest: string; plan: unknown };
  await installer.installPreCommitHook({ ...options, dryRun: true, preview: value => { result = value as typeof result; } });
  return result;
}

describe('administrative Git hook installation', () => {
  it('previews without creating the hooks directory, refuses a missing grant, and applies the exact approved bytes', async () => {
    const f = await fixture(); const planned = await review(f.installer);
    expect(planned.action.category).toBe('admin.hooks.install');
    expect(planned.inputDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(existsSync(join(f.project, '.git/hooks'))).toBe(false);
    await expect(f.installer.installPreCommitHook()).rejects.toThrow('administrative-grant-missing');
    expect(existsSync(join(f.project, '.git/hooks'))).toBe(false);
    const grant = await nativeAdminApproval(f.project, planned.action);
    await f.installer.installPreCommitHook({ grantId: grant.grantId });
    expect(await readFile(f.hook, 'utf8')).toBe((planned.plan as { writes: { content: string }[] }).writes[0].content);
    expect((await stat(f.hook)).mode & 0o777).toBe(0o755);
    const receiptsDir = join(f.project, '.aiwg/effects/authorization');
    const receipts = await Promise.all((await readdir(receiptsDir)).map(async name =>
      JSON.parse(await readFile(join(receiptsDir, name), 'utf8'))));
    expect(receipts).toContainEqual(expect.objectContaining({ tier: 'administrative',
      authorizationGrant: expect.objectContaining({ grantId: grant.grantId }) }));
  });

  it('names the digest mismatch when content or input changes', async () => {
    const f = await fixture(); const planned = await review(f.installer);
    const grant = await nativeAdminApproval(f.project, planned.action);
    await expect(f.installer.installPreCommitHook({ grantId: grant.grantId, configPath: 'other.json' }))
      .rejects.toThrow('administrative-digest-mismatch');
    await expect(f.installer.installPreCommitHook({ digest: `sha256:${'0'.repeat(64)}` }))
      .rejects.toThrow('administrative-digest-mismatch');
    expect(existsSync(f.hook)).toBe(false);
  });

  it('requires the configured threshold and never substitutes an unconfirmed grant', async () => {
    const f = await fixture(true, 2); const planned = await review(f.installer);
    const grant = await nativeAdminApproval(f.project, planned.action);
    await expect(f.installer.installPreCommitHook({ grantId: grant.grantId })).rejects.toThrow('threshold-not-met:1/2');
    expect(existsSync(f.hook)).toBe(false);
  });

  it('binds append preimages, executable mode and ancestor state in the plan', async () => {
    const f = await fixture(); await mkdir(join(f.project, '.git/hooks'));
    await writeFile(f.hook, '#!/bin/sh\necho operator'); await chmod(f.hook, 0o700);
    const planned = await review(f.installer, { append: true });
    const grant = await nativeAdminApproval(f.project, planned.action);
    await writeFile(f.hook, '#!/bin/sh\necho changed');
    await expect(f.installer.installPreCommitHook({ append: true, grantId: grant.grantId })).rejects.toThrow('digest-mismatch');
    expect(await readFile(f.hook, 'utf8')).toContain('changed');
    expect((await stat(f.hook)).mode & 0o777).toBe(0o700);
  });

  it('rejects linked hook destinations before any authorization or write', async () => {
    const f = await fixture(); const external = join(f.project, 'operator-hook');
    await writeFile(external, 'operator'); await mkdir(join(f.project, '.git/hooks'));
    await symlink(external, f.hook);
    await expect(f.installer.installPreCommitHook({ force: true })).rejects.toThrow('administrative-hook-symlink');
    expect(await readFile(external, 'utf8')).toBe('operator');
  });

  it('refuses preimage drift after grant consumption and before installing', async () => {
    const f = await fixture(); await mkdir(join(f.project, '.git/hooks'));
    await writeFile(f.hook, 'operator');
    const planned = await review(f.installer, { force: true });
    const grant = await nativeAdminApproval(f.project, planned.action);
    const authorize = adminPlan.authorizeAdminPlan;
    const gate = vi.spyOn(adminPlan, 'authorizeAdminPlan').mockImplementation(async (...args) => {
      const result = await authorize(...args);
      await writeFile(f.hook, 'changed during authorization');
      return result;
    });
    await expect(f.installer.installPreCommitHook({ force: true, grantId: grant.grantId })).rejects.toThrow('administrative-plan-stale');
    expect(await readFile(f.hook, 'utf8')).toBe('changed during authorization');
    gate.mockRestore(); await writeFile(f.hook, 'operator');
    await expect(f.installer.installPreCommitHook({ force: true, grantId: grant.grantId })).rejects.toThrow('already-used');
  });

  it('preserves legacy output and bytes without an administrative ceiling and creates no review', async () => {
    const f = await fixture(false); const preview = vi.fn(); const log = vi.spyOn(console, 'log');
    const prepare = vi.spyOn(hookPlan, 'installReviewedGitHook');
    await f.installer.installPreCommitHook({ preview });
    const bytes = await readFile(f.hook, 'utf8');
    expect(bytes).toContain('# AIWG pre-commit hook');
    expect(preview).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled();
    await f.installer.installPreCommitHook({ force: true, preview });
    expect(await readFile(f.hook, 'utf8')).toBe(bytes);
    expect(preview).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(existsSync(join(f.project, '.aiwg/security/artifact-trust-root.json'))).toBe(false);
  });

  it('prepares both supported hook types and rejects unknown types', async () => {
    const f = await fixture();
    expect(prepareGitHookInstallation(f.project, 'pre-push', 'push').plan.writes[0]).toMatchObject({ content: 'push', mode: 0o755 });
    expect(() => prepareGitHookInstallation(f.project, 'post-merge', 'other')).toThrow('Unsupported Git hook');
  });

  it('binds exact preimage bytes even when distinct bytes decode to the same UTF-8 text', async () => {
    const f = await fixture(); await mkdir(join(f.project, '.git/hooks'));
    const first = Buffer.from([0xff]), second = Buffer.from([0xfe]);
    expect(first.toString('utf8')).toBe(second.toString('utf8'));
    await writeFile(f.hook, first);
    const one = prepareGitHookInstallation(f.project, 'pre-commit', 'new hook', { force: true });
    await writeFile(f.hook, second);
    const two = prepareGitHookInstallation(f.project, 'pre-commit', 'new hook', { force: true });
    expect(one.plan.writes[0].beforeDigest).not.toBe(two.plan.writes[0].beforeDigest);
  });
});
