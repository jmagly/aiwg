// Recover obsolete project-local owners while preserving edited and live foreign skills.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deploySkillDir } from '../../../tools/agents/providers/base-skill-copy.mjs';
import { prepareRuleDeployment, commitRuleDeploymentPlan, disposeRuleDeploymentPlan } from '../../../tools/agents/providers/rule-delivery.mjs';
import { canDeploySkill } from '../../../src/providers/skill-ownership.mjs';
import { isBackupSource } from '../../../src/providers/source-paths.mjs';

let root, source, target, dest;
const write = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); };
const receiptFile = () => path.join(dest, 'demo/.aiwg-manifest.json');
const receipt = () => JSON.parse(fs.readFileSync(receiptFile(), 'utf8'));
const options = () => ({ target, srcRoot: path.dirname(path.dirname(source)), mode: 'all',
  deploySource: 'project-local', deployVersion: 'test', deployBehaviors: false, quiet: true,
  ruleSources: [], bindingEntries: [], config: {}, pinConfigs: { project: {}, user: {} }, bundleOnly: true });
const provider = { name: 'claude', paths: { skills: '.agents/skills', rules: '.claude/rules' } };
const plans = [];
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-local-redeploy-'));
  target = path.join(root, 'project');
  source = path.join(target, '.aiwg/addons/demo/skills/demo');
  dest = path.join(target, '.agents/skills');
  write(path.join(source, 'SKILL.md'), 'Old skill\n');
  write(path.join(source, 'resource.txt'), 'Old resource\n');
  deploySkillDir(source, dest, {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubEnv('AIWG_ROOT', '');
});
afterEach(() => {
  plans.splice(0).forEach(disposeRuleDeploymentPlan);
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});
function owner(skillSource, owners) {
  const current = receipt();
  current.skillSource = skillSource;
  if (owners) current.managed['SKILL.md'].owners = owners;
  fs.writeFileSync(receiptFile(), JSON.stringify(current));
}
async function redeploy(extra = {}) {
  const plan = await prepareRuleDeployment({ ...options(), ...extra }, provider, opts => {
    deploySkillDir(path.join(opts.srcRoot, 'skills/demo'), path.join(opts.target, '.agents/skills'), opts);
  });
  plans.push(plan);
  commitRuleDeploymentPlan(plan);
}

it.each(['staging', 'windows-staging', 'missing'])('heals an unchanged %s owner on ordinary staged deploy', async kind => {
  owner(kind === 'staging' ? path.join(os.tmpdir(), 'aiwg-rule-deploy-gone/local-input/0/skills/demo')
    : kind === 'windows-staging' ? 'C:\\Temp\\aiwg-rule-deploy-gone\\local-input\\0\\skills\\demo'
      : path.join(path.dirname(source), 'removed'));
  write(path.join(source, 'SKILL.md'), 'Current skill\n');
  await redeploy();
  expect(fs.readFileSync(path.join(dest, 'demo/SKILL.md'), 'utf8')).toBe('Current skill\n');
  expect(receipt().skillSource).toBe(source);
  expect(JSON.stringify(receipt())).not.toMatch(/aiwg-rule-(deploy|input)-/);
});

it.each(['SKILL.md', 'resource.txt', 'unrecorded.txt'])('never heals an edited %s or changes its old receipt', async file => {
  owner(path.join(os.tmpdir(), 'aiwg-rule-deploy-gone/local-input/0/skills/demo'));
  write(path.join(dest, 'demo', file), 'Operator edit');
  const before = fs.readFileSync(receiptFile(), 'utf8');
  write(path.join(source, 'SKILL.md'), 'Current skill\n');
  await expect(redeploy()).rejects.toThrow('ownership collision');
  expect(fs.readFileSync(path.join(dest, 'demo', file), 'utf8')).toBe('Operator edit');
  expect(fs.readFileSync(receiptFile(), 'utf8')).toBe(before);
});

it.each(['live-addon', 'dead-other-addon', 'recorded-foreign'])('refuses automatic recovery from %s', async kind => {
  const foreign = path.join(target, '.aiwg/addons/other/skills/demo');
  if (kind === 'live-addon') write(path.join(foreign, 'SKILL.md'), 'Live foreign source');
  owner(kind === 'recorded-foreign' ? path.join(os.tmpdir(), 'aiwg-rule-deploy-gone/local-input/0/skills/demo') : foreign,
    kind === 'recorded-foreign' ? ['other'] : undefined);
  await expect(redeploy()).rejects.toThrow('ownership collision');
  expect(fs.readFileSync(path.join(dest, 'demo/SKILL.md'), 'utf8')).toBe('Old skill\n');
  const warning = vi.mocked(console.warn).mock.calls.flat().join('\n');
  expect(warning).toContain('skipped; inspect the winning source');
  expect(warning).not.toContain('aiwg-rule-deploy-');
  if (kind !== 'recorded-foreign') expect(warning).toContain(foreign);
});

it('updates a managed copy with a different sourceHash, including --force, and preserves edits', async () => {
  await redeploy({ copyStandardSkills: true, copyMode: true });
  const oldHash = receipt().managed['SKILL.md'].sourceHash;
  write(path.join(source, 'SKILL.md'), 'Current skill\n');
  await redeploy({ force: true, copyStandardSkills: true, copyMode: true });
  expect(fs.readFileSync(path.join(dest, 'demo/SKILL.md'), 'utf8')).toBe('Current skill\n');
  expect(receipt().managed['SKILL.md'].sourceHash).not.toBe(oldHash);
  write(path.join(dest, 'demo/SKILL.md'), 'Operator edit');
  write(path.join(source, 'SKILL.md'), 'Next skill\n');
  await redeploy({ force: true, copyStandardSkills: true, copyMode: true });
  expect(fs.readFileSync(path.join(dest, 'demo/SKILL.md'), 'utf8')).toBe('Operator edit');
});

it('ignores backup manifests and installed localPaths before freezing deployment inputs', async () => {
  const backup = path.join(target, '.aiwg/backups/restore/demo');
  write(path.join(backup, 'manifest.json'), '{"id":"demo"}');
  write(path.join(backup, 'rules/backup.md'), '---\nactivation: summary\nsummary: Backup rule\n---\nOld backup');
  write(path.join(backup, 'skills/demo/SKILL.md'), 'Old backup');
  write(path.join(source, 'SKILL.md'), 'Current skill\n');
  const config = { installed: { backup: { localPath: '.aiwg/backups/restore/demo' }, demo: { localPath: '.aiwg/addons/demo' } } };
  write(path.join(target, '.aiwg/aiwg.config'), JSON.stringify(config));
  const plan = await prepareRuleDeployment({ ...options(), config, pinConfigs: { project: config, user: {} }, ruleSources: undefined }, provider, opts => {
    expect(opts.pinConfigs.project.installed.backup).toBeUndefined();
    expect(opts.ruleDelivery.rules).toEqual([]);
    deploySkillDir(path.join(opts.srcRoot, 'skills/demo'), path.join(opts.target, '.agents/skills'), opts);
  });
  plans.push(plan);
  expect(plan.sourceMappings.some(mapping => isBackupSource(mapping.from))).toBe(false);
  commitRuleDeploymentPlan(plan);
  expect(fs.readFileSync(path.join(dest, 'demo/SKILL.md'), 'utf8')).toBe('Current skill\n');
});

it('rejects direct backup and unmapped staging sources before writing a receipt', () => {
  for (const directory of ['.aiwg/backups/restore/demo/skills/demo', 'aiwg-rule-deploy-orphan/local-input/0/skills/demo']) {
    const from = path.join(root, directory);
    write(path.join(from, 'SKILL.md'), 'Unsafe source');
    expect(() => deploySkillDir(from, dest, { force: true })).toThrow(/Backup content|unmapped AIWG staging/);
  }
});

it('compares an existing staged owner using its logical source', () => {
  const staged = path.join(os.tmpdir(), 'aiwg-rule-deploy-current/local-input/0/skills/demo');
  expect(canDeploySkill({ ...receipt(), skillSource: staged }, source, {
    logicalInputPath: file => file === staged ? source : file,
  })).toBe(true);
});

it('refuses promotion of an unmapped staging owner in a nested receipt', async () => {
  const plan = await prepareRuleDeployment(options(), provider, opts => {
    write(path.join(opts.target, '.agents/skills/unmapped/.aiwg-manifest.json'), JSON.stringify({
      nested: { sourcePath: path.join(os.tmpdir(), 'aiwg-rule-deploy-unknown/input/demo') }, managed: {},
    }));
  });
  plans.push(plan);
  expect(() => commitRuleDeploymentPlan(plan)).toThrow('Cannot save an unmapped AIWG staging sourcePath');
  expect(fs.existsSync(path.join(dest, 'unmapped/.aiwg-manifest.json'))).toBe(false);
});

it('heals an owner recorded by manifest id when the addon directory has another name', async () => {
  write(path.join(options().srcRoot, 'manifest.json'), JSON.stringify({ id: 'custom-addon-id' }));
  owner(path.join(os.tmpdir(), 'aiwg-rule-deploy-gone/local-input/0/skills/demo'), ['custom-addon-id']);
  write(path.join(source, 'SKILL.md'), 'Current skill\n');
  await redeploy();
  expect(fs.readFileSync(path.join(dest, 'demo/SKILL.md'), 'utf8')).toBe('Current skill\n');
  expect(receipt().skillSource).toBe(source);
});

it('preserves logical ownership through a provider helper that rebuilds its options', async () => {
  owner(path.join(os.tmpdir(), 'aiwg-rule-deploy-gone/local-input/0/skills/demo'));
  write(path.join(source, 'SKILL.md'), 'Current skill\n');
  const plan = await prepareRuleDeployment(options(), provider, opts => {
    const from = path.join(opts.srcRoot, 'skills/demo');
    const to = path.join(opts.target, '.agents/skills');
    deploySkillDir(from, to, { provider: 'codex' });
    const staged = JSON.parse(fs.readFileSync(path.join(to, 'demo/.aiwg-manifest.json'), 'utf8'));
    expect(staged.skillSource).toBe(from);
    expect(opts.logicalInputPath(staged.skillSource)).toBe(source);
  });
  plans.push(plan);
  commitRuleDeploymentPlan(plan);
  expect(fs.readFileSync(path.join(dest, 'demo/SKILL.md'), 'utf8')).toBe('Current skill\n');
  expect(receipt().skillSource).toBe(source);
});

describe('a project whose folder was renamed, copied or cloned', () => {
  const formerSource = () => path.join(root, 'former/.aiwg/addons/demo/skills/demo');
  const current = () => fs.readFileSync(path.join(dest, 'demo/SKILL.md'), 'utf8');
  it.each(['gone', 'still present'])('updates the copy when the former folder is %s', async state => {
    owner(formerSource());
    if (state === 'still present') write(path.join(formerSource(), 'SKILL.md'), 'Old skill\n');
    write(path.join(source, 'SKILL.md'), 'Current skill\n');
    await redeploy();
    expect(current()).toBe('Current skill\n');
    expect(receipt().skillSource).toBe(source);
  });
  it('keeps an edited copy and says so', async () => {
    owner(formerSource());
    write(path.join(dest, 'demo/SKILL.md'), 'Edited by hand\n');
    write(path.join(source, 'SKILL.md'), 'Current skill\n');
    await expect(redeploy()).rejects.toThrow('ownership collision');
    expect(current()).toBe('Edited by hand\n');
  });
  it('does not take a user-wide skill from another project that still has it', () => {
    const shared = path.join(root, 'home/.agents/skills');
    write(path.join(formerSource(), 'SKILL.md'), 'Old skill\n');
    deploySkillDir(formerSource(), shared, {});
    const recorded = JSON.parse(fs.readFileSync(path.join(shared, 'demo/.aiwg-manifest.json'), 'utf8'));
    const opts = { skillDir: path.join(shared, 'demo') };
    expect(canDeploySkill(recorded, source, opts)).toBe(false);
    fs.rmSync(path.join(root, 'former'), { recursive: true });
    expect(canDeploySkill(recorded, source, opts)).toBe(true);
  });
});
