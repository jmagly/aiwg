// Prepare first-run worker context before publishing a plan that pins its config.
import type { HandlerContext, HandlerResult } from './types.js';
import type { WorkerPlanSnapshot } from '../../models/resolver.js';
import { WorkerPolicyError } from '../../models/provider-policy.js';
import { ensureWorkerContextBootstrap, mapCliToProviderId, WorkerContextBootstrapError } from '../../config/worker-context.js';
import { parseWorkerCommandArgs, resolveWorkerInvocation, workerInvocationDiagnostic,
  type WorkerCommandPlan, type WorkerInvocationDriver } from '../../serve/worker-invocation.js';
import { shellRefusalDiagnostics } from './models-refusal.js';

export interface ModelsWorkerServices {
  load(ctx: HandlerContext): Promise<{ snapshot: WorkerPlanSnapshot; drivers: Record<string, WorkerInvocationDriver> }>;
  now?(): string;
  ensureContext?(plan: WorkerCommandPlan, snapshot: WorkerPlanSnapshot): Promise<boolean>;
}

export async function ensureResolvedWorkerContext(plan: WorkerCommandPlan, snapshot: WorkerPlanSnapshot): Promise<boolean> {
  if (plan.invocation?.readiness !== 'launchable' || !plan.invocation.cwd) return false;
  const { cwd: workdir, selected } = plan.invocation;
  const mapped = mapCliToProviderId(selected.cli, snapshot.config.parallelism);
  if (!('provider' in mapped) || !mapped.provider) {
    throw new WorkerContextBootstrapError(`cannot ensure worker context for CLI '${selected.cli}'`,
      'configure the worker CLI with an adapter that maps to an AIWG provider', { workdir });
  }
  return (await ensureWorkerContextBootstrap({ workdir, provider: mapped.provider, projectLocal: true })).ensured;
}

export async function resolveDirect(ctx: HandlerContext, services: ModelsWorkerServices): Promise<HandlerResult> {
  let shell = false;
  try {
    const request = parseWorkerCommandArgs(ctx.args.slice(1));
    shell = request.format === 'shell';
    let inputs = await services.load(ctx);
    let plan = await resolveWorkerInvocation(inputs.snapshot, request, inputs.drivers, services.now?.());
    if (plan.invocation?.readiness === 'launchable' && await services.ensureContext?.(plan, inputs.snapshot)) {
      // Deployment writes inventory into aiwg.config as well as provider records.
      // Reload every trusted input; never edit or relax the saved digest bindings.
      inputs = await services.load(ctx);
      plan = await resolveWorkerInvocation(inputs.snapshot, request, inputs.drivers, services.now?.());
    }
    const runnable = plan.invocation?.readiness === 'launchable';
    if (shell && !runnable) console.error(JSON.stringify({ status: 'blocked', diagnostics: shellRefusalDiagnostics(plan) }, null, 2));
    else if (shell && plan.invocation?.transport === 'shell') console.log(plan.invocation.shellCommand);
    else console.log(JSON.stringify(plan, null, 2));
    return { exitCode: runnable ? 0 : 2 };
  } catch (error) {
    const diagnostic = { status: 'blocked', diagnostics: [workerInvocationDiagnostic(error, error instanceof WorkerPolicyError
      && error.code === 'OG_ADAPTER_UNQUALIFIED' ? '/parallelism/clis' : '/request')] };
    if (shell) console.error(JSON.stringify(diagnostic, null, 2));
    else console.log(JSON.stringify(diagnostic, null, 2));
    return { exitCode: 2 };
  }
}
