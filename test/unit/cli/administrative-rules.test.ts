// Pins/groups use the actual rules CLI and the existing native-confirmed grant path.
import { cp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rulesHandler } from '../../../src/cli/handlers/rules.js';
import { writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import { requireAdministrativeAction } from '../../../src/policy/admin-action.js';
import { adminConsumerFixture, nativeAdminApproval } from '../../helpers/admin-consumers.js';

const roots: string[] = [];
const frameworkRoot = resolve(import.meta.dirname, '../../..');
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture(enabled = true) {
  const f = await adminConsumerFixture(roots, enabled);
  await cp(join(frameworkRoot, 'test/fixtures/rule-delivery'), join(f.project, 'bundle'), { recursive: true });
  f.config.installed = { fixture: { version: '1', source: 'project-local', localPath: 'bundle', deployedTo: {}, installedAt: '' } };
  await writeAiwgConfig(f.project, f.config);
  return { ...f, run: (args: string[]) => rulesHandler.execute({ args, rawArgs: ['rules', ...args], cwd: f.project, frameworkRoot }) };
}

describe('administrative rule writes', () => {
  it.each([['pin', '--all'], ['group', 'set', 'daily', 'fixture']])('reviews and authorizes %j once before the config write', async (...args) => {
    const f = await fixture(); const command = [...args, '--no-deploy', '--json'];
    const file = join(f.project, '.aiwg/aiwg.config'); const before = await readFile(file, 'utf8');
    expect(await f.run(command)).toMatchObject({ exitCode: 1, message: expect.stringContaining('administrative-grant-missing') });
    expect(await readFile(file, 'utf8')).toBe(before);
    const preview = await f.run([...command, '--dry-run']);
    expect(preview.exitCode, preview.message).toBe(0);
    expect(JSON.parse(preview.message!)).toMatchObject({ projection_refusal: 'administrative-rule-projection-plan-unavailable' });
    expect(JSON.parse(preview.message!)).not.toHaveProperty('redeploy');
    const review = JSON.parse(preview.message!).authorization;
    expect(review.action.category).toBe('admin.rule.write');
    expect(await readFile(file, 'utf8')).toBe(before);
    const approval = await nativeAdminApproval(f.project, review.action);
    expect(await f.run([...command, '--grant', approval.grantId])).toMatchObject({ exitCode: 0 });
    await expect(requireAdministrativeAction(f.project, review.action.category, review.inputDigest,
      review.action.resources, { grantId: approval.grantId })).rejects.toThrow('already-used');
  });

  it('preserves no-policy dry-run output and unapproved mutation behavior', async () => {
    const f = await fixture(false);
    const preview = await f.run(['pin', '--all', '--no-deploy', '--json', '--dry-run']);
    expect(preview.exitCode, preview.message).toBe(0);
    expect(JSON.parse(preview.message!)).not.toHaveProperty('authorization');
    expect(await f.run(['pin', '--all', '--no-deploy', '--json'])).toMatchObject({ exitCode: 0 });
  });
  it('refuses unbound provider projection before the config effect under an administrative ceiling', async () => {
    const f = await fixture(); f.config.providers = ['codex']; await writeAiwgConfig(f.project, f.config);
    const file = join(f.project, '.aiwg/aiwg.config'); const before = await readFile(file, 'utf8');
    const result = await f.run(['pin', '--all', '--json']);
    expect(result).toMatchObject({ exitCode: 1, message: expect.stringContaining('administrative-rule-projection-plan-unavailable') });
    expect(await readFile(file, 'utf8')).toBe(before);
  });
});
