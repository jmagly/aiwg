import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminConsumerFixture, nativeAdminApproval } from '../../helpers/admin-consumers.js';
import { writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import { installAiwgHooks } from '../../../src/extensions/claude-hooks-installer.js';
import { registerHooks } from '../../../src/cli/cli-extension-loader.js';
import { installCodexPromptDiscovery } from '../../../src/smiths/hook-bridge/codex-translator.js';
import { hooksHandler } from '../../../src/cli/handlers/hooks.js';
import { withAuthorizedDeployment } from '../../../src/cli/deployment-authorization-context.js';
import { bridgeAll } from '../../../src/smiths/hook-bridge/index.js';

const roots: string[] = [];
const frameworkRoot = path.resolve('.');
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
async function fixture() {
  const f = await adminConsumerFixture(roots);
  f.config.authorization!.hitl!.tiers!.administrative!.categories = ['admin.hooks.install', 'admin.deploy'];
  await writeAiwgConfig(f.project, f.config); return f;
}
async function tree(root: string): Promise<unknown> {
  const result: Record<string, unknown> = {};
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    result[entry.name] = entry.isDirectory() ? await tree(file) : (await fs.readFile(file)).toString('base64');
  }
  return result;
}
const subcommands = { start: { file: 'start.mjs', description: 'Start', hook_event: 'SessionStart' } };

describe('standalone hook administrative plans', () => {
  it.each(['claude', 'codex', 'manifest'])('%s refuses before any destination is created', async installer => {
    const f = await fixture(); const before = await tree(f.project);
    const options = { projectPath: f.project, frameworkRoot };
    const run = installer === 'claude' ? () => installAiwgHooks(options)
      : installer === 'codex' ? () => installCodexPromptDiscovery(options)
        : () => registerHooks(f.project, 'demo', subcommands);
    await expect(run()).rejects.toThrow('Administrative authorization escalates');
    expect(await tree(f.project)).toEqual(before);
  });
  it('uses a matching native grant for the prepared Claude scripts and settings', async () => {
    const f = await fixture(); const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const options = { projectPath: f.project, frameworkRoot };
    await installAiwgHooks({ ...options, dryRun: true });
    const reviewed = JSON.parse(log.mock.calls.at(-1)![0]);
    expect(reviewed.action.category).toBe('admin.hooks.install');
    const grant = await nativeAdminApproval(f.project, reviewed.action);
    await installAiwgHooks({ ...options, grantId: grant.grantId });
    expect(await fs.readFile(path.join(f.project, '.claude/hooks/aiwg-prompt-discovery.cjs'), 'utf8')).toContain('AIWG');
    expect(JSON.parse(await fs.readFile(path.join(f.project, '.claude/settings.json'), 'utf8')).hooks).toBeDefined();
  });
  it('the CLI consumes --grant and --authorize as selectors and previews a manifest installation', async () => {
    const f = await fixture(); const manifest = path.join(f.project, 'hooks-manifest.json');
    await fs.writeFile(manifest, JSON.stringify({ subcommands }));
    const args = ['install', '--manifest', manifest, '--namespace', 'demo'];
    const ctx = { cwd: f.project, frameworkRoot, rawArgs: ['hooks'], args };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await hooksHandler.execute({ ...ctx, args: [...args, '--dry-run'] })).exitCode).toBe(0);
    const review = JSON.parse(log.mock.calls.at(-1)![0]);
    await nativeAdminApproval(f.project, review.action);
    const result = await hooksHandler.execute({ ...ctx, args: [...args, '--authorize', review.inputDigest] });
    expect(result.exitCode, result.message).toBe(0);
    expect(await fs.readFile(path.join(f.project, '.claude/settings.json'), 'utf8')).toContain('aiwg demo start');
    expect((await hooksHandler.execute({ ...ctx, args: [...args, '--grant'] })).message).toContain('requires one value');
  });
  it('an already authorized deployment covers nested hooks without consuming another grant', async () => {
    const f = await fixture();
    await withAuthorizedDeployment(() => registerHooks(f.project, 'demo', subcommands));
    expect(await fs.readFile(path.join(f.project, '.claude/settings.json'), 'utf8')).toContain('aiwg demo start');
  });
  it('synchronous Muse installation keeps its API and refuses before any writes', async () => {
    const f = await fixture(); const before = await tree(f.project);
    const result = await hooksHandler.execute({ cwd: f.project, frameworkRoot, rawArgs: ['hooks'], args: ['install', '--provider', 'muse'] });
    expect(result.exitCode).toBe(1); expect(result.message).toContain('Administrative authorization escalates');
    expect(await tree(f.project)).toEqual(before);
  });
  it('a user-hook grant binds the selection and remains usable after mismatched attempts', async () => {
    const f = await fixture(); const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { installUserHooks } = await import('../../../tools/agents/providers/user-hooks.mjs');
    const options = { authorizationProject: f.project };
    await installUserHooks('claude', { ...options, dryRun: true });
    const review = JSON.parse(log.mock.calls.at(-1)![0]);
    const grant = await nativeAdminApproval(f.project, review.action);
    const home = path.join(f.project, 'user'); const before = await tree(home);
    for (const selection of [{ hooks: false }, { attribution: false }, { commandsOnly: true },
      { rulesOnly: true }, { skillsOnly: true }, { kernelOnly: true }]) {
      await expect(installUserHooks('claude', { ...options, ...selection, grantId: grant.grantId }))
        .rejects.toThrow(/input|digest|mismatch/);
      expect(await tree(home)).toEqual(before);
    }
    await installUserHooks('claude', { ...options, grantId: grant.grantId });
    expect(await fs.readFile(path.join(home, '.claude/hooks/aiwg-prompt-discovery.cjs'), 'utf8')).toContain('AIWG');
  });
  it('an aggregate bridge grant binds Factory compatibility settings preimages', async () => {
    const f = await fixture(); const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const settings = path.join(f.project, '.factory/settings.json');
    await fs.mkdir(path.dirname(settings)); await fs.writeFile(settings, '{"theme":"before"}');
    const sources = [{ id: 'reviewed-hook', description: 'Review', events: ['SessionStart' as const], command: 'echo ready' }];
    const options = { projectPath: f.project };
    await bridgeAll(sources, ['factory'], { ...options, dryRun: true });
    const review = JSON.parse(log.mock.calls.at(-1)![0]);
    const grant = await nativeAdminApproval(f.project, review.action);
    await fs.writeFile(settings, '{"theme":"after"}'); const before = await tree(f.project);
    await expect(bridgeAll(sources, ['factory'], { ...options, grantId: grant.grantId })).rejects.toThrow(/input|digest|mismatch/);
    expect(await tree(f.project)).toEqual(before);
  });
});
