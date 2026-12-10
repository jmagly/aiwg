// Cover the shared rule writer in both project and temporary user scope.
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setRuleConfigKey } from '../../../src/config/rule-config-writer.js';
import { authorizeConfigWrite } from '../../../src/config/administrative-config.js';
import { main } from '../../../src/config/cli.js';
import { adminConsumerFixture, nativeAdminApproval } from '../../helpers/admin-consumers.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
describe('shared administrative rule writer', () => {
  it('authorizes an explicitly in-project user config, including JSON preview and the normal write path', async () => {
    const f = await adminConsumerFixture(roots); const dir = join(f.project, 'user');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const write = (options = {}) => setRuleConfigKey(f.project, 'user', 'rules', '{}', dir, { options });
    await expect(write()).rejects.toThrow('administrative-grant-missing');
    await write({ dryRun: true });
    const review = JSON.parse(String(log.mock.calls.at(-1)![0]));
    expect(review.action.resources).toEqual(['user/aiwg.config']);
    const approval = await nativeAdminApproval(f.project, review.action);
    await write({ grantId: approval.grantId });
    expect(JSON.parse(await readFile(join(dir, 'aiwg.config'), 'utf8')).rules).toEqual({});
  });
  it('retains no-policy user writes, read-only previews and whole-rule validation', async () => {
    const f = await adminConsumerFixture(roots, false); const dir = join(f.project, 'user');
    await setRuleConfigKey(f.project, 'user', 'rules', '{}', dir);
    const file = join(dir, 'aiwg.config'); const before = await readFile(file, 'utf8');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await setRuleConfigKey(f.project, 'user', 'rules.inline_budget_tokens', '1200', dir, { options: { dryRun: true } });
    expect(JSON.parse(String(log.mock.calls.at(-1)![0]))).toMatchObject({ dryRun: true });
    expect(await readFile(file, 'utf8')).toBe(before);
    await expect(setRuleConfigKey(f.project, 'user', 'rules', 'invalid', dir)).rejects.toThrow('must be an object');
    await expect(setRuleConfigKey(f.project, 'user', 'rules.__proto__', '{}', dir)).rejects.toThrow();
  });
  it('returns project previews through the supplied review sink and validates malformed selectors', async () => {
    const f = await adminConsumerFixture(roots);
    let review: any;
    await setRuleConfigKey(f.project, 'project', 'rules', '{}', undefined,
      { options: { dryRun: true }, preview: value => { review = value; } });
    expect(review).toMatchObject({ enforced: true, action: { category: 'admin.rule.write' } });
    const approval = await nativeAdminApproval(f.project, review.action);
    await setRuleConfigKey(f.project, 'project', 'rules', '{}', undefined, { options: { grantId: approval.grantId } });
    expect(JSON.parse(await readFile(join(f.project, '.aiwg/aiwg.config'), 'utf8')).rules).toEqual({});
  });
  it('keeps whole-authorization dry-runs read-only when HITL is unchanged, while leaving real RBAC writes to their owner', async () => {
    const f = await adminConsumerFixture(roots); let preview: unknown;
    expect(await authorizeConfigWrite(f.project, 'authorization', f.config,
      { options: { dryRun: true }, preview: result => { preview = result; } })).toBe(true);
    expect(preview).toMatchObject({ dryRun: true });
    expect(await authorizeConfigWrite(f.project, 'authorization', f.config)).toBe(false);
    expect(await authorizeConfigWrite(f.project, 'delivery.mode', f.config)).toBe(false);
  });
  it('accepts user-scope CLI selectors and prints one preview without claiming a write', async () => {
    const f = await adminConsumerFixture(roots); const cwd = process.cwd();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      process.chdir(f.project);
      const command = ['set', '--user', '--config-dir', join(f.project, 'user'), 'rules', '{}'];
      await main([...command, '--dry-run']);
      expect(log.mock.calls).toHaveLength(1);
      const reviewed = JSON.parse(String(log.mock.calls[0][0]));
      const approved = await nativeAdminApproval(f.project, reviewed.action);
      await main([...command, '--grant', approved.grantId]);
      expect(JSON.parse(await readFile(join(f.project, 'user/aiwg.config'), 'utf8')).rules).toEqual({});
    } finally { process.chdir(cwd); }
  });
});
