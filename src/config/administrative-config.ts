import { policyValueFileArgs } from './policy-value-file.js';
// Existing config setters own normalization/validation; this adapter binds their reviewed candidate.
import { renewPolicyReviewArgs } from './policy-renewal-cli.js';
import { writeCapturedPolicyConfig } from './host-policy-write.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { access } from 'node:fs/promises';
import { getConfigPath, type AiwgConfig } from './aiwg-config.js';
import { projectAiwgPath } from './project-artifacts.js';
import { authorizeAdminPlan, administrativeResource, administrativeTierConfigured, captureAdminFile,
  parseAdminPlanOptions, recheckAdminFiles, type AdminPlanOptions } from '../policy/admin-plan.js';
import { hitlDigest } from '../policy/hitl.js';
import { prepareAdoptionRenewalArgs } from './adoption-renewal-cli.js';

const input = new AsyncLocalStorage<AdminPlanOptions>();
export const protectedConfigKey = (key: string) => /^(rules|authorization\.hitl)(\.|$)/.test(key) || key === 'authorization';

export async function dispatchAdminConfigArgs(args: string[], run: (args: string[]) => Promise<void>): Promise<boolean> {
  if (args[0] === 'set' && args.includes('--renew-policy-review')) { await renewPolicyReviewArgs(args); return true; }
  if (args[0] === 'set' && args.includes('--prepare-adoption-renewal')) {
    await prepareAdoptionRenewalArgs(args);
    return true;
  }
  if (args[0] === 'set' && (args.includes('--value-file') || args.includes('--key') && args.includes('--authorize'))) { await policyValueFileArgs(args); return true; }
  if (!['set', 'reset'].includes(args[0]) || args.some(arg => ['--apply', '--propose', '--recover', '--parallelism', '--worker-selection'].some(flag => arg === flag || arg.startsWith(`${flag}=`)))) return false;
  const parsed = parseAdminPlanOptions(args);
  const positionals: string[] = [];
  for (let i = 1; i < parsed.args.length; i++) {
    const arg = parsed.args[i];
    if (['--target', '--prefix', '--config-dir'].includes(arg)) { i++; continue; }
    if (!arg.startsWith('--')) positionals.push(arg);
  }
  const dryRun = parsed.args.includes('--dry-run');
  if (!protectedConfigKey(positionals[0] ?? '') && !dryRun && !parsed.options.digest && !parsed.options.grantId) return false;
  if (!dryRun && parsed.args.length === args.length) return false;
  await input.run({ ...parsed.options, dryRun }, () => run(parsed.args.filter(arg => arg !== '--dry-run')));
  return true;
}

export interface RuleWriteReview {
  options?: AdminPlanOptions;
  preview?: (result: unknown) => void;
}

/** Includes both participating config copies. External writes fail closed under this tier. */
export async function authorizeConfigWrite(project: string, key: string, config: AiwgConfig,
  review: RuleWriteReview = {}): Promise<boolean> {
  const options = review.options ?? input.getStore() ?? {};
  const captured = await writeCapturedPolicyConfig(project, config, options, key);
  if (captured) {
    (review.preview ?? (value => console.log(JSON.stringify(value, null, 2))))(captured);
    return true;
  }
  if (!protectedConfigKey(key)) {
    if (options.dryRun) (review.preview ?? (value => console.log(JSON.stringify(value, null, 2))))({ dryRun: true, config });
    return !!options.dryRun;
  }
  if (!await administrativeTierConfigured(project)) {
    if (options.dryRun) (review.preview ?? (value => console.log(JSON.stringify(value, null, 2))))({ dryRun: true, config });
    return !!options.dryRun;
  }
  const files = [getConfigPath(project)];
  const copy = projectAiwgPath(project, 'aiwg.config');
  if (!files.includes(copy)) {
    try { await access(projectAiwgPath(project)); files.push(copy); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const inputs = await Promise.all(files.map(captureAdminFile));
  const category = key === 'rules' || key.startsWith('rules.') ? 'admin.rule.write' : 'admin.policy.write';
  // Whole authorization replacements must not evade the HITL gate, but RBAC-only writes stay owned by #4932.
  if (key === 'authorization' && inputs[0].before !== null
    && hitlDigest(JSON.parse(inputs[0].before).authorization?.hitl ?? null) === hitlDigest(config.authorization?.hitl ?? null)) {
    if (options.dryRun) (review.preview ?? (value => console.log(JSON.stringify(value, null, 2))))({ dryRun: true, config });
    return !!options.dryRun;
  }
  const plan = { writes: inputs.map(({ file, before }) => ({ file, beforeDigest: hitlDigest(before),
    content: JSON.stringify(config, null, 2) + '\n' })) };
  const result = await authorizeAdminPlan(project, category, plan, files.map(file => administrativeResource(project, file)), options);
  if (options.dryRun) (review.preview ?? (value => console.log(JSON.stringify(value, null, 2))))({ ...result, plan });
  else await recheckAdminFiles(inputs);
  return !!options.dryRun;
}

export const adminConfigOptions = () => input.getStore() ?? {};
