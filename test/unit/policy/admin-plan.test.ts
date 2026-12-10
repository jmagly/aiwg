// The rollout adapter delegates authority to the part-one resolver and only snapshots host inputs.
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { administrativeResource, authorizeAdminPlan, captureAdminFile, parseAdminPlanOptions, recheckAdminFiles } from '../../../src/policy/admin-plan.js';
import { adminConsumerFixture, nativeAdminApproval } from '../../helpers/admin-consumers.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
describe('administrative plan adapter', () => {
  it('does not open signing or authorization state for a project without an administrative ceiling', async () => {
    const f = await adminConsumerFixture(roots, false);
    await expect(authorizeAdminPlan(f.project, 'admin.rule.write', { rules: {} }, ['.aiwg/aiwg.config']))
      .resolves.toMatchObject({ enforced: false });
  });
  it('canonicalizes equivalent normalized input and enforces single use', async () => {
    const f = await adminConsumerFixture(roots);
    const reviewed = await authorizeAdminPlan(f.project, 'admin.rule.write', { b: 2, a: 1 }, ['.aiwg/aiwg.config'], { dryRun: true });
    const approval = await nativeAdminApproval(f.project, reviewed.action!);
    await expect(authorizeAdminPlan(f.project, 'admin.rule.write', { a: 1, b: 2 }, ['.aiwg/aiwg.config'], { grantId: approval.grantId }))
      .resolves.toMatchObject({ enforced: true, inputDigest: reviewed.inputDigest, receipt: { effectId: expect.any(String) } });
    await expect(authorizeAdminPlan(f.project, 'admin.rule.write', { a: 1, b: 2 }, ['.aiwg/aiwg.config'], { grantId: approval.grantId }))
      .rejects.toThrow('already-used');
  });
  it('detects changes to absent and present file preimages and refuses external resources', async () => {
    const f = await adminConsumerFixture(roots, false); const file = join(f.project, 'candidate');
    const missing = await captureAdminFile(file); expect(missing.before).toBeNull();
    await recheckAdminFiles([missing]); await writeFile(file, 'one');
    await expect(recheckAdminFiles([missing])).rejects.toThrow('administrative-plan-stale');
    const present = await captureAdminFile(file); await writeFile(file, 'two');
    await expect(recheckAdminFiles([present])).rejects.toThrow('administrative-plan-stale');
    expect(administrativeResource(f.project, file)).toBe('candidate');
    expect(() => administrativeResource(f.project, join(f.project, '../outside'))).toThrow('outside-project');
  });
  it('keeps selectors out of positional inputs and refuses duplicate/missing values', () => {
    expect(parseAdminPlanOptions(['pin', '--grant', 'native-id', '--all'])).toEqual({ args: ['pin', '--all'], options: { grantId: 'native-id' } });
    expect(() => parseAdminPlanOptions(['--authorize'])).toThrow('requires one value');
    expect(() => parseAdminPlanOptions(['--authorize', 'digest', '--authorize', 'other'])).toThrow('requires one value');
    expect(() => parseAdminPlanOptions(['--grant', 'id', '--authorize', 'digest'])).toThrow('one authorization selector');
  });
});
