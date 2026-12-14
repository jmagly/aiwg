// Migration approval binds synthetic local inputs before any config, backup or archive write.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stewardHandler } from '../../../../src/cli/handlers/steward.js';
import { emptyConfig, readAiwgConfig, writeAiwgConfig } from '../../../../src/config/aiwg-config.js';
import { hitlDigest } from '../../../../src/policy/hitl.js';
import { REPO_ACCESS_MANIFEST_PATHS } from '../../../../src/policy/repo-access.js';
import { adminConsumerFixture } from '../../../helpers/admin-consumers.js';
import { installAuthorizationRoot } from '../../../fixtures/effects/authorization-trust.js';
import * as environment from '../../../../src/cli/env.js';
import * as prompts from '../../../../src/cli/prompt-utils.js';

const roots: string[] = [];
const frameworkRoot = resolve(import.meta.dirname, '../../../..');
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function snapshot(root: string, directories = false): Promise<unknown[]> {
  const entries: unknown[] = [];
  const walk = async (file: string): Promise<void> => {
    const info = await stat(file);
    if (info.isDirectory()) {
      if (directories) entries.push([file, info.mode, info.mtimeMs]);
      for (const name of (await readdir(file)).sort()) await walk(join(file, name));
    } else entries.push([file, info.mode, info.mtimeMs, await readFile(file, 'utf8')]);
  };
  await walk(root); return entries;
}
async function fixture(signed = false) {
  const f = await adminConsumerFixture(roots, signed);
  // Keep synthetic HOME outside the project snapshot, as in an operator workspace.
  let project = join(f.project, 'project');
  vi.stubEnv('AIWG_ARTIFACTS_PATH', join(project, '.aiwg'));
  if (signed) {
    // The legacy project has no normalized model; its parent supplies the ceiling.
    project = join(f.project, 'member');
    f.config.workspace = { name: 'parent' };
    f.config.repos = [{ name: 'member', path: 'member', allowed: ['read'] }];
    await writeAiwgConfig(f.project, f.config);
    vi.stubEnv('AIWG_ARTIFACTS_PATH', '');
  }
  const config = { ...emptyConfig(), delivery: undefined, workspace: signed ? { member_of: '..' } : { name: 'migration' },
    repos: signed ? undefined : [{ name: 'child', path: './child', allowed: ['read' as const, 'push' as const] }] };
  await writeAiwgConfig(project, config);
  if (signed) await installAuthorizationRoot(project, f.root, f.ledger.now());
  const file = join(project, '.aiwg/aiwg.config');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(environment, 'isInteractive').mockReturnValue(false);
  const consent = vi.spyOn(prompts, 'askConsent');
  const run = (flags = ['--apply']) => {
    const args = ['permissions', 'migrate', ...flags];
    return stewardHandler.execute({ args, rawArgs: ['steward', ...args], cwd: project, frameworkRoot });
  };
  const preview = async () => {
    const result = await run(['--dry-run']);
    expect(result.exitCode, result.message).toBe(0);
    return JSON.parse(String(log.mock.calls.at(-1)![0]));
  };
  const manifest = async (index = 0, text?: string) => {
    const path = join(project, REPO_ACCESS_MANIFEST_PATHS[index]);
    await mkdir(resolve(path, '..'), { recursive: true });
    await writeFile(path, text ?? 'defaultPolicy: deny\nrepos:\n  - name: historical\n    path: .\n    allowed: [read]\n');
    return path;
  };
  return { ...f, project, config, file, log, consent, run, preview, manifest };
}
function terminal(consent: ReturnType<typeof vi.spyOn>, value: boolean) {
  vi.spyOn(environment, 'isInteractive').mockReturnValue(true);
  const close = vi.fn();
  vi.spyOn(prompts, 'createPromptInterface').mockReturnValue({ close } as never);
  consent.mockResolvedValue({ kind: 'answered', value });
  return close;
}

describe('steward permissions migration approval (#5010)', () => {
  it('refuses a detached CLI including --yes and leaves every file unchanged', async () => {
    const f = await fixture(); await f.manifest();
    const before = await snapshot(f.project);
    const result = await promisify(execFile)(process.execPath,
      [join(frameworkRoot, 'bin/aiwg.mjs'), 'steward', 'permissions', 'migrate', '--apply', '--yes'],
      { cwd: f.project, env: process.env, timeout: 60_000 }).then(output => ({ ...output, code: 0 }), error => error);
    expect(result.code).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain('steward permissions migrate --dry-run');
    expect(`${result.stdout}${result.stderr}`).toContain('A person has to approve this change in a terminal');
    expect(await snapshot(f.project)).toEqual(before);
  });

  it('declines without creating a backup or archived manifest', async () => {
    const f = await fixture(); await f.manifest();
    const before = await snapshot(f.project);
    const close = terminal(f.consent, false);
    expect((await f.run()).exitCode).toBe(1);
    expect(await snapshot(f.project)).toEqual(before);
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows exact config, backup, source removals and archive contents before terminal consent', async () => {
    const f = await fixture(); const sources = [await f.manifest(), await f.manifest(1)];
    const old = await readFile(f.file, 'utf8');
    const review = await f.preview();
    expect(review.inputDigest).toBe(hitlDigest(review.plan));
    expect(review.action.category).toBe('admin.policy.write');
    expect(review.plan.writes).toHaveLength(6);
    expect(review.plan.writes[0].beforeDigest).toBe(hitlDigest(old));
    expect(review.plan.writes[1]).toMatchObject({ content: old, beforeDigest: hitlDigest(null) });
    terminal(f.consent, true);
    f.consent.mockImplementationOnce(async () => {
      expect(await readFile(f.file, 'utf8')).toBe(old);
      for (const source of sources) await expect(stat(`${source}.migrated.bak`)).rejects.toThrow();
      return { kind: 'answered', value: true };
    });
    expect(await f.run()).toMatchObject({ exitCode: 0 });
    for (const write of review.plan.writes) {
      if (write.content === null) await expect(stat(write.file)).rejects.toThrow();
      else expect(await readFile(write.file, 'utf8')).toBe(write.content);
    }
    expect((await readAiwgConfig(f.project))?.authorization?.permissions['repo.push']).toBeDefined();
    expect(String(f.consent.mock.calls[0][1])).toContain(review.inputDigest);
  });

  it('stops under a policy that requires signed approval and points to the adoption plan', async () => {
    const f = await fixture(true); await f.manifest(); terminal(f.consent, true);
    const before = await snapshot(f.project);
    const result = await f.run();
    expect(result.exitCode).toBe(1); expect(result.message).toContain('requires a signed approval');
    expect(await snapshot(f.project)).toEqual(before); expect(f.consent).not.toHaveBeenCalled();
  });

  it.each(['config', 'manifest', 'new-manifest', 'archive', 'backup', 'copy'])('refuses changed %s during consent before migration writes', async changed => {
    const f = await fixture(); const source = await f.manifest();
    const corpus = join(f.project, 'corpus'); await mkdir(corpus);
    vi.stubEnv('AIWG_ARTIFACTS_PATH', corpus); await writeAiwgConfig(f.project, f.config);
    const review = await f.preview();
    const configBefore = await readFile(f.file, 'utf8');
    const backup = review.plan.writes.find((w: any) => w.file.includes('/backups/')).file;
    terminal(f.consent, true);
    let changedFile = '';
    f.consent.mockImplementationOnce(async () => {
      changedFile = changed === 'config' ? f.file : changed === 'manifest' ? source
        : changed === 'archive' ? `${source}.migrated.bak` : changed === 'backup' ? backup
        : changed === 'copy' ? join(corpus, 'aiwg.config') : join(f.project, REPO_ACCESS_MANIFEST_PATHS[1]);
      await mkdir(resolve(changedFile, '..'), { recursive: true }); await writeFile(changedFile, 'concurrent edit');
      return { kind: 'answered', value: true };
    });
    const result = await f.run();
    expect(result.exitCode).toBe(1); expect(result.message).toContain('administrative-plan-stale');
    expect(await readFile(f.file, 'utf8')).toBe(changed === 'config' ? 'concurrent edit' : configBefore);
    if (changed !== 'backup') await expect(stat(backup)).rejects.toThrow();
    if (changed !== 'archive') await expect(stat(`${source}.migrated.bak`)).rejects.toThrow();
    expect(await readFile(source, 'utf8')).toBe(changed === 'manifest' ? 'concurrent edit' : review.plan.writes.find((w: any) => w.file === `${source}.migrated.bak`).content);
  });

  it('writes only initial default deny without approval when there are no legacy allows', async () => {
    const f = await fixture(); delete f.config.repos;
    await writeAiwgConfig(f.project, f.config);
    expect(await f.run()).toMatchObject({ exitCode: 0 });
    expect((await readAiwgConfig(f.project))?.authorization).toMatchObject({ default_effect: 'deny', permissions: {}, roles: {}, assignments: [] });
    expect(f.consent).not.toHaveBeenCalled();
  });

  it('keeps already normalized config and remaining manifests unchanged', async () => {
    const f = await fixture(); delete f.config.repos;
    await writeAiwgConfig(f.project, f.config); await f.run(); await f.manifest();
    const before = await snapshot(f.project, true);
    expect(await f.run()).toMatchObject({ exitCode: 0 });
    expect(await snapshot(f.project, true)).toEqual(before);
    expect(f.log.mock.calls.at(-1)?.[0]).toContain('already normalized');
  });

  it('dry-run is deterministic and preserves files, modes and directory mtimes', async () => {
    const f = await fixture(); await f.manifest();
    const before = await snapshot(f.project, true);
    const first = await f.preview();
    expect(await f.preview()).toEqual(first);
    expect(first.inputDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(await snapshot(f.project, true)).toEqual(before);
    expect(f.consent).not.toHaveBeenCalled();
  });
});
