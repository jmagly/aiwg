import { accountCliArgs } from '../../helpers/cli-test-account.mjs';
// Exercise startup and router effects with a compiled CLI and isolated user settings.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminConsumerFixture, nativeAdminApproval } from '../../helpers/admin-consumers.js';
import { writeAiwgConfig } from '../../../src/config/aiwg-config.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
async function fixture() {
  const f = await adminConsumerFixture(roots);
  f.config.authorization!.hitl!.tiers!.administrative!.categories = ['admin.deploy'];
  await writeAiwgConfig(f.project, f.config); return f;
}
function invoke(project: string, args: string[]) {
  return execFileSync(process.execPath, accountCliArgs(path.join(project, 'test-account.json'), args), { cwd: project, timeout: 120_000, encoding: 'utf8',
    env: { ...process.env, AIWG_UPDATE_CHECK: '0', npm_config_offline: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
}
async function tree(root: string): Promise<unknown> {
  const result: Record<string, unknown> = {};
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    result[entry.name] = entry.isDirectory() ? await tree(file) : (await fs.readFile(file)).toString('base64');
  }
  return result;
}
describe('administrative deployment CLI startup', () => {
  it.each(['use', 'refresh', 'upgrade'])('%s refuses before notifier, installation migration, telemetry or command writes', async command => {
    const f = await fixture(); const before = await tree(f.project);
    const args = command === 'use' ? ['use', 'all', '--declare', '--provider', 'claude'] : [command, '--provider', 'claude', '--offline'];
    expect(() => invoke(f.project, args)).toThrow(/Administrative authorization escalates/);
    expect(await tree(f.project)).toEqual(before);
  });
  it('prints a stable intent and applies a native-confirmed grant through startup and router', async () => {
    const f = await fixture(); const args = ['use', 'all', '--declare', '--provider', 'claude'];
    const before = await tree(f.project);
    const review = JSON.parse(invoke(f.project, [...args, '--dry-run']));
    expect(await tree(f.project)).toEqual(before);
    expect(JSON.parse(invoke(f.project, [...args, '--dry-run'])).inputDigest).toBe(review.inputDigest);
    const grant = await nativeAdminApproval(f.project, review.action);
    expect(invoke(f.project, [...args, '--grant', grant.grantId])).toContain('Declared all for claude');
    expect(JSON.parse(await fs.readFile(path.join(f.project, '.aiwg/aiwg.config'), 'utf8')).installed.all).toBeDefined();
  });
  it('one deployment grant covers provider output and nested project hook installers', async () => {
    const f = await fixture();
    const args = ['use', 'all', '--provider', 'claude', '--no-utils', '--no-context-files', '--no-project-local', '--skip-conflicts', '--yes', '--quiet'];
    const review = JSON.parse(invoke(f.project, [...args, '--dry-run']));
    const grant = await nativeAdminApproval(f.project, review.action);
    invoke(f.project, [...args, '--grant', grant.grantId]);
    expect(await fs.readFile(path.join(f.project, '.claude/hooks/aiwg-prompt-discovery.cjs'), 'utf8')).toContain('AIWG');
  }, 150_000);
  it.each(['refresh', 'upgrade'])('%s applies a matching grant through the real command', async command => {
    const f = await fixture();
    const args = command === 'refresh' ? ['refresh', '--provider', 'claude', '--packages-only', '--offline']
      : ['upgrade', '--provider', 'claude', '--skip-check', '--offline'];
    const review = JSON.parse(invoke(f.project, [...args, '--dry-run']));
    const grant = await nativeAdminApproval(f.project, review.action);
    expect(() => invoke(f.project, [...args, '--grant', grant.grantId])).not.toThrow();
  }, 60_000);
  it('the standalone Muse CLI applies a matching native grant through its synchronous adapter', async () => {
    const f = await fixture();
    f.config.authorization!.hitl!.tiers!.administrative!.categories.push('admin.hooks.install');
    await writeAiwgConfig(f.project, f.config);
    const args = ['hooks', 'install', '--provider', 'muse'];
    const review = JSON.parse(invoke(f.project, [...args, '--dry-run']));
    const grant = await nativeAdminApproval(f.project, review.action);
    invoke(f.project, [...args, '--grant', grant.grantId]);
    expect(await fs.readFile(path.join(f.project, '.muse/hooks.json'), 'utf8')).toContain('UserPromptSubmit');
  }, 60_000);
});
