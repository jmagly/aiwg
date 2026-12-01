// Attach host-observed scope verdicts to existing worker run and verification records.
import { importImpl } from '../../_resolve-impl.mjs';

export async function prepareWorkerScope(brief, cwd, runtimePaths = []) {
  const { captureWorkerScope } = await importImpl(import.meta.url, 'serve/worker-scope.mjs');
  return captureWorkerScope(brief, cwd, runtimePaths);
}

export async function workerScopeVerdict(scope, cwd) {
  if (!scope) return {};
  const { inspectWorkerScope } = await importImpl(import.meta.url, 'serve/worker-scope.mjs');
  return inspectWorkerScope(scope, cwd);
}

export async function finalizeWorkerScope(scope, workdir, result) {
  Object.assign(result, await workerScopeVerdict(scope, workdir));
  if (result.acceptableForIntegration === false) result.errorCode ??= 'WORKER_SCOPE_REJECTED';
}

