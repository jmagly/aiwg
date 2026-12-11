import fs from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminConsumerFixture, nativeAdminApproval } from '../../helpers/admin-consumers.js';
import { writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import { UseHandler } from '../../../src/cli/handlers/use.js';
import { refreshHandler } from '../../../src/cli/handlers/refresh.js';
import { updateHandler } from '../../../src/cli/handlers/update.js';
import { buildDeploymentIntent } from '../../../src/cli/deployment-intent.js';
import { withDeploymentAuthorization } from '../../../src/cli/deployment-authorization.js';
import type { HandlerContext } from '../../../src/cli/handlers/types.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
async function fixture(enabled = true) {
  const f = await adminConsumerFixture(roots, enabled);
  if (enabled) {
    f.config.authorization!.hitl!.tiers!.administrative!.categories = ['admin.deploy', 'admin.hooks.install'];
    await writeAiwgConfig(f.project, f.config);
  }
  const source = join(f.project, 'source'); await fs.mkdir(source);
  await fs.writeFile(join(source, 'package.json'), '{"version":"1.2.3"}');
  const ctx: HandlerContext = { cwd: f.project, frameworkRoot: source,
    args: ['all', '--declare', '--provider', 'claude'], rawArgs: ['use'] };
  return { ...f, source, ctx };
}
async function tree(root: string): Promise<unknown> {
  const result: Record<string, string | unknown> = {};
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const file = join(root, entry.name);
    result[entry.name] = entry.isDirectory() ? await tree(file) : (await fs.readFile(file)).toString('base64');
  }
  return result;
}
async function preview(ctx: HandlerContext, command: 'use' | 'refresh' | 'update' = 'use') {
  const run = withDeploymentAuthorization(command, async () => { throw new Error('preview entered apply'); });
  const result = await run({ ...ctx, args: [...ctx.args, '--dry-run'] });
  expect(result.exitCode, result.message).toBe(0);
  return JSON.parse(result.message!);
}

describe('administrative deployment intent', () => {
  it('applies a matching native-confirmed grant once through the actual use handler', async () => {
    const f = await fixture(); const reviewed = await preview(f.ctx);
    const grant = await nativeAdminApproval(f.project, reviewed.action);
    const result = await new UseHandler().execute({ ...f.ctx, args: [...f.ctx.args, '--grant', grant.grantId] });
    expect(result.exitCode, result.message).toBe(0);
    const receiptsDir = join(f.project, '.aiwg/effects/authorization');
    const receipts = await Promise.all((await fs.readdir(receiptsDir)).map(async file => JSON.parse(await fs.readFile(join(receiptsDir, file), 'utf8'))));
    expect(receipts).toContainEqual(expect.objectContaining({ tier: 'administrative', authorizationGrant: expect.objectContaining({ grantId: grant.grantId }) }));
    expect(JSON.parse(await fs.readFile(join(f.project, '.aiwg/aiwg.config'), 'utf8')).installed.all).toBeDefined();
    const retry = await new UseHandler().execute({ ...f.ctx, args: [...f.ctx.args, '--grant', grant.grantId] });
    expect(retry.exitCode).toBe(1);
  });
  it.each(['use', 'refresh', 'update'] as const)('%s refuses a missing grant before the tree changes', async command => {
    const f = await fixture();
    const ctx = { ...f.ctx, args: command === 'use' ? f.ctx.args : ['--provider', 'claude', '--offline'], rawArgs: [command] };
    const before = await tree(f.project);
    const handler = command === 'use' ? new UseHandler() : command === 'refresh' ? refreshHandler : updateHandler;
    const result = await handler.execute(ctx);
    expect(result.exitCode).toBe(1);
    expect(result.message).toContain('Administrative authorization escalates');
    expect(await tree(f.project)).toEqual(before);
  });
  it('names a different-intent grant mismatch and leaves every file untouched', async () => {
    const f = await fixture(); const reviewed = await preview(f.ctx);
    const grant = await nativeAdminApproval(f.project, reviewed.action);
    const before = await tree(f.project);
    const result = await new UseHandler().execute({ ...f.ctx, args: [...f.ctx.args, '--copy-all', '--grant', grant.grantId] });
    expect(result.exitCode).toBe(1); expect(result.message).toMatch(/digest-mismatch/);
    expect(await tree(f.project)).toEqual(before);
  });
  it.each(['config', 'source'])('a changed %s invalidates the reviewed intent', async changed => {
    const f = await fixture(); const reviewed = await preview(f.ctx);
    const grant = await nativeAdminApproval(f.project, reviewed.action);
    if (changed === 'source') {
      await fs.mkdir(join(f.source, 'tools'));
      await fs.writeFile(join(f.source, 'tools/deploy.mjs'), 'export const changed = true;');
    }
    else { f.config.providers = ['claude', 'codex']; await writeAiwgConfig(f.project, f.config); }
    const before = await tree(f.project);
    const result = await new UseHandler().execute({ ...f.ctx, args: [...f.ctx.args, '--grant', grant.grantId] });
    expect(result.exitCode).toBe(1); expect(result.message).toMatch(/digest-mismatch/);
    expect(await tree(f.project)).toEqual(before);
  });
  it('dry-run and apply recompute the same canonical digest, including sorted flags', async () => {
    const f = await fixture(); const reviewed = await preview(f.ctx);
    const normalized = await buildDeploymentIntent('use', { ...f.ctx, args: ['all', '--provider', 'claude', '--declare'] });
    expect(normalized.inputDigest).toBe(reviewed.inputDigest);
    const grant = await nativeAdminApproval(f.project, reviewed.action);
    const apply = vi.fn(async () => ({ exitCode: 0 }));
    expect((await withDeploymentAuthorization('use', apply)({ ...f.ctx, args: [...f.ctx.args, '--authorize', reviewed.inputDigest] })).exitCode).toBe(0);
    expect(apply).toHaveBeenCalledOnce(); expect(grant.grantId).toBeTruthy();
  });
  it('never reads or includes credential values while describing their nonsecret selectors', async () => {
    const f = await fixture(); vi.stubEnv('TEST_DEPLOY_TOKEN', 'super-secret-deploy-value');
    const secretFile = join(f.project, 'bearer'); await fs.writeFile(secretFile, 'file-secret-value');
    for (const args of [['--resource-token-env', 'TEST_DEPLOY_TOKEN'], ['--resource-token-file', secretFile], ['--resource-token-stdin']]) {
      const reviewed = await preview({ ...f.ctx, args: [...f.ctx.args, ...args] });
      expect(JSON.stringify(reviewed)).not.toMatch(/super-secret-deploy-value|file-secret-value/);
    }
  });
  it.each(['use', 'refresh', 'update'] as const)('%s has byte-identical no-ceiling output and executes exactly once', async command => {
    const f = await fixture(false); const calls: HandlerContext[] = [];
    const execute = async (ctx: HandlerContext) => { calls.push(ctx); return { exitCode: 0, message: 'legacy bytes\n', rawOutput: true }; };
    const before = await tree(f.project);
    expect(await withDeploymentAuthorization(command, execute)(f.ctx)).toEqual(await execute(f.ctx));
    expect(calls).toEqual([f.ctx, f.ctx]); expect(await tree(f.project)).toEqual(before);
  });
  it('requires values for every authorization selector without entering apply', async () => {
    const f = await fixture(false); const execute = vi.fn();
    for (const flag of ['--grant', '--authorize']) {
      const result = await withDeploymentAuthorization('use', execute)({ ...f.ctx, args: [...f.ctx.args, flag] });
      expect(result.message).toContain('requires one value');
    }
    expect(execute).not.toHaveBeenCalled();
  });
  it('binds compatibility config bytes at an external artifact root', async () => {
    const f = await fixture(); const storage = join(f.project, 'storage'); await fs.mkdir(storage);
    await fs.rename(join(f.project, '.aiwg/aiwg.config'), join(storage, 'aiwg.config'));
    vi.stubEnv('AIWG_ARTIFACTS_PATH', storage);
    const before = await buildDeploymentIntent('use', f.ctx);
    await fs.writeFile(join(storage, 'aiwg.config'), JSON.stringify({ ...f.config, providers: ['claude', 'codex'] }));
    expect((await buildDeploymentIntent('use', f.ctx)).inputDigest).not.toBe(before.inputDigest);
  });
  it('normalizes update channel/version/offline selectors and refuses ignored target syntax', async () => {
    const f = await fixture();
    const ctx = { ...f.ctx, args: ['--channel', 'latest', '--version', '2026.12.3', '--offline'] };
    const reviewed = await buildDeploymentIntent('update', ctx);
    expect(reviewed.descriptor.installation).toMatchObject({ channel: 'stable', requestedVersion: '2026.12.3', offline: true,
      futurePackageBytes: 'unknown until update' });
    expect((await buildDeploymentIntent('update', { ...ctx, args: ['--version', '2026.12.3', '--offline', '--channel', 'stable'] })).inputDigest).toBe(reviewed.inputDigest);
    await expect(buildDeploymentIntent('refresh', { ...ctx, args: ['--target', f.project] })).rejects.toThrow('does not accept --target');
    await expect(buildDeploymentIntent('refresh', { ...ctx, args: ['--provider=claude'] })).rejects.toThrow('separate flag value');
  });
  it('expands workspace profiles without treating the workspace profile as an addon profile', async () => {
    const f = await fixture();
    const reviewed = await buildDeploymentIntent('use', { ...f.ctx, args: ['--profile', 'sdlc', '--provider', 'claude'] });
    expect(reviewed.descriptor.operations).toContainEqual(expect.objectContaining({ bundles: expect.arrayContaining(['sdlc-complete']),
      additive: { addons: [], extensions: [] }, profiles: {} }));
  });
});
