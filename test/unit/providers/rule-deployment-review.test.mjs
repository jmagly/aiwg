import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { prepareRuleDeployment, disposeRuleDeploymentPlan, commitRuleDeploymentPlan } from '../../../tools/agents/providers/rule-delivery.mjs';
import { describeRuleDeploymentPlan } from '../../../tools/agents/providers/rule-deployment-review.mjs';

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-review-')); roots.push(root);
  const source = path.join(root, 'source'), target = path.join(root, 'target');
  fs.mkdirSync(source); fs.mkdirSync(path.join(target, '.cursor'), { recursive: true });
  fs.writeFileSync(path.join(source, 'asset.md'), 'source');
  const opts = { srcRoot: source, target, mode: 'all', ruleSources: [], bindingEntries: [],
    deployBehaviors: false, pinConfigs: { project: {}, user: {} }, quiet: true };
  const provider = { name: 'cursor', paths: { rules: '.cursor/rules' } };
  const deploy = async ({ target: stage }) => {
    fs.writeFileSync(path.join(stage, '.cursor/new'), Buffer.from([0, 255, 1]));
  };
  const prepare = () => prepareRuleDeployment(opts, provider, deploy);
  return { plan: await prepare(), target, prepare };
}

describe('retained provider plan review', () => {
  it('exposes exact binary hashes, all preimages and anchors without promoting or leaking ownership', async () => {
    const { plan, target } = await fixture();
    try {
      const review = describeRuleDeploymentPlan(plan);
      expect(review.outputs).toContainEqual({ path: path.join(target, '.cursor/new'), kind: 'file',
        mode: fs.statSync(path.join(plan.stage, '.cursor/new')).mode & 0o7777,
        digest: createHash('sha256').update(Buffer.from([0, 255, 1])).digest('hex') });
      expect(review.preimages).toEqual(plan.preimages); expect(review.anchors).toEqual(plan.anchors);
      expect(review).not.toHaveProperty('lease'); expect(JSON.stringify(review)).not.toContain(plan.temp);
      expect(fs.existsSync(path.join(target, '.cursor/new'))).toBe(false);
      review.preimages.length = 0; review.anchors.length = 0;
      expect(describeRuleDeploymentPlan(plan).preimages.length).toBeGreaterThan(0);
      commitRuleDeploymentPlan(plan);
      expect(fs.readFileSync(path.join(target, '.cursor/new'))).toEqual(Buffer.from([0, 255, 1]));
    } finally { disposeRuleDeploymentPlan(plan); }
  });
  it('refuses a changed stage instead of describing replacement bytes', async () => {
    const { plan } = await fixture();
    try {
      fs.writeFileSync(path.join(plan.stage, '.cursor/new'), 'changed');
      expect(() => describeRuleDeploymentPlan(plan)).toThrow('Staged provider output changed');
      expect(() => commitRuleDeploymentPlan(plan)).toThrow('Staged provider output changed');
    } finally { disposeRuleDeploymentPlan(plan); }
  });
  it('refuses an unowned descriptor', () => {
    expect(() => describeRuleDeploymentPlan({})).toThrow('Unowned or modified');
  });
  it('binds each retained stage interpretation even when an output has identical bytes', async () => {
    const f = await fixture(); const other = await f.prepare();
    try {
      const first = describeRuleDeploymentPlan(f.plan), second = describeRuleDeploymentPlan(other);
      expect(first.outputs.find(item => item.path === path.join(f.target, '.cursor/new')))
        .toEqual(second.outputs.find(item => item.path === path.join(f.target, '.cursor/new')));
      expect(first.normalizationDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(first.normalizationDigest).not.toBe(second.normalizationDigest);
      expect(JSON.stringify(first)).not.toContain(f.plan.temp);
    } finally { disposeRuleDeploymentPlan(f.plan); disposeRuleDeploymentPlan(other); }
  });
});
