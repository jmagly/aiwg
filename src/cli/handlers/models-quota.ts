// Handle exact-scope quota maintenance through the existing models command.
import { clearWorkerQuotaObservations } from '../../models/worker-quota-observations.mjs';
import type { HandlerContext, HandlerResult } from './types.js';

export async function handleModelsQuota(ctx: HandlerContext): Promise<HandlerResult> {
  const usage = 'Usage: aiwg models quota clear --scope <quota-scope> [--dry-run] [--json]';
  const args = ctx.args.slice(2);
  let scope: string | undefined;
  if (ctx.args[1] !== 'clear') return { exitCode: 2, message: usage };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--scope' && args[i + 1] && !args[i + 1].startsWith('--')) {
      if (scope !== undefined) return { exitCode: 2, message: usage };
      scope = args[++i];
    } else if (arg.startsWith('--scope=') && scope === undefined) scope = arg.slice(8);
    else if (arg !== '--json' && arg !== '--dry-run') return { exitCode: 2, message: usage };
  }
  if (!scope?.trim()) return { exitCode: 2, message: usage };
  const dryRun = ctx.dryRun === true || args.includes('--dry-run');
  const removed = await clearWorkerQuotaObservations({ cwd: ctx.cwd, quotaScope: scope, dryRun });
  console.log(JSON.stringify({ quotaScope: scope, dryRun, removed }, null, 2));
  return { exitCode: 0 };
}
