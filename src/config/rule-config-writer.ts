// Rule config writes share the existing project setter and rule validation owner.
import path from 'node:path';
import { projectConfigSet } from './cli.js';
import { adminConfigOptions, type RuleWriteReview } from './administrative-config.js';
import { administrativeTierConfigured, administrativeResource, authorizeAdminPlan, captureAdminFile, recheckAdminFiles } from '../policy/admin-plan.js';
import { hitlDigest } from '../policy/hitl.js';
import { assertSafeConfigPath, setDottedPath } from './cli.js';

/** Same configuration owner and validation used by the rules command wrappers. */
export async function setRuleConfigKey(cwd: string, source: 'project' | 'user', key: string, raw: string, userConfigDir?: string, review: RuleWriteReview = {}): Promise<void> {
  assertSafeConfigPath(key);
  if (source === 'project') {
    await projectConfigSet(key, raw, ['--project', '--target', cwd], true, review);
    return;
  }
  const { loadRulePinConfigs, rulePinConfigPath, installedRuleCapabilities, validateRulePinCapabilities } = await import('../rules/pins.mjs');
  const { mkdir, writeFile, rename } = await import('node:fs/promises');
  const configs = loadRulePinConfigs(cwd, undefined, userConfigDir);
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = raw; }
  setDottedPath(configs.user as Record<string, unknown>, key, value);
  const { validateProjectRulePrecedence } = await import('../rules/project-precedence.js');
  const errors = [...validateRulePinCapabilities(configs.user.rules, installedRuleCapabilities(configs), configs.project.rules?.pin_groups), ...validateProjectRulePrecedence(cwd, configs.user, 'user', userConfigDir)];
  if (errors.length) throw new Error(errors.join('\n'));
  const file = rulePinConfigPath(cwd, 'user', userConfigDir);
  const options = review.options ?? adminConfigOptions();
  if (await administrativeTierConfigured(cwd)) {
    const previous = await captureAdminFile(file);
    const plan = { writes: [{ file, beforeDigest: hitlDigest(previous.before), content: JSON.stringify(configs.user, null, 2) + '\n' }] };
    const checked = await authorizeAdminPlan(cwd, 'admin.rule.write', plan, [administrativeResource(cwd, file)], options);
    if (options.dryRun) { (review.preview ?? (value => console.log(JSON.stringify(value, null, 2))))({ ...checked, plan }); return; }
    await recheckAdminFiles([previous]);
  } else if (options.dryRun) { (review.preview ?? (value => console.log(JSON.stringify(value, null, 2))))({ dryRun: true, config: configs.user }); return; }
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(configs.user, null, 2) + '\n');
  await rename(temp, file);
}
