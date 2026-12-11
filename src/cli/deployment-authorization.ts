// Outer boundary: consume administrative authority before the existing handler has any effects.
import path from 'node:path';
import { getProjectDir } from '../config/aiwg-config.js';
import { administrativeTierConfigured, authorizeAdminPlan, parseAdminPlanOptions } from '../policy/admin-plan.js';
import { buildDeploymentIntent, type DeploymentCommand } from './deployment-intent.js';
import { deploymentAuthorized, withAuthorizedDeployment } from './deployment-authorization-context.js';
import type { HandlerContext, HandlerResult } from './handlers/types.js';

export function withDeploymentAuthorization(command: DeploymentCommand,
  execute: (ctx: HandlerContext) => Promise<HandlerResult>) {
  return async (original: HandlerContext): Promise<HandlerResult> => {
    if (deploymentAuthorized()) return execute(original);
    try {
      const parsed = parseAdminPlanOptions(original.args);
      const ctx = parsed.args.length === original.args.length ? original : { ...original, args: parsed.args };
      const target = path.resolve(getProjectDir(ctx, ctx.args));
      const governing = await administrativeTierConfigured(ctx.cwd) ? ctx.cwd
        : await administrativeTierConfigured(target) ? target : undefined;
      // Rollout compatibility: do not resolve, hash or prepare anything new.
      if (!governing) return execute(ctx);
      const intent = await buildDeploymentIntent(command, ctx);
      const dryRun = ctx.dryRun || ctx.args.includes('--dry-run');
      const checked = await authorizeAdminPlan(governing, 'admin.deploy', intent.descriptor, ['deployment'],
        { ...parsed.options, dryRun });
      if (dryRun) return { exitCode: 0, rawOutput: true, message: JSON.stringify({ ...checked, descriptor: intent.descriptor }, null, 2) };
      if ((await buildDeploymentIntent(command, ctx)).inputDigest !== intent.inputDigest) throw new Error('administrative-deployment-intent-stale');
      // All nested use passes and hook installers share this non-transferable scope.
      return await withAuthorizedDeployment(() => execute(ctx));
    } catch (error) {
      return { exitCode: 1, message: error instanceof Error ? error.message : String(error) };
    }
  };
}
