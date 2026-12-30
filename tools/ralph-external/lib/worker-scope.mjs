// Attach host-observed scope verdicts to existing worker run and verification records.
import { importImpl } from '../../_resolve-impl.mjs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createCaptureFile } from './worker-capture.mjs';

export async function prepareWorkerScope(brief, cwd, runtimePaths = []) {
  const { captureWorkerScope } = await importImpl(import.meta.url, 'serve/worker-scope.mjs');
  return captureWorkerScope(brief, cwd, runtimePaths);
}

export async function prepareLaunchWorkerScope(brief, invocation, paths, runDir, captureOwner) {
  const { readWorkerScope } = await importImpl(import.meta.url, 'serve/worker-scope.mjs');
  if (!readWorkerScope(brief)) return null;
  const runtime = [...Object.values(paths).flatMap(filename => [filename, `${filename}.launch-owner`]),
    ...['invocation.json', 'final-evidence.json', '.launch-owner'].map(name => join(runDir, name))];
  let hostRecordFile, hostReceiptRoots;
  if (invocation.accessRole) {
    const { readRoleHookSettings } = await importImpl(import.meta.url, 'roles/launch.js');
    const { prepareWorkerRoleAudit, prepareWorkerRoleReceiptPaths } = await importImpl(import.meta.url, 'roles/tool-hook.js');
    const context = await readRoleHookSettings(invocation);
    runtime.push(context.settingsPath, await realpath(await prepareWorkerRoleAudit(invocation.cwd)));
    hostReceiptRoots = await Promise.all((await prepareWorkerRoleReceiptPaths(invocation.cwd)).map(filename => realpath(filename)));
    hostRecordFile = `${paths.final}.scope-records.jsonl`;
    runtime.push(hostRecordFile);
  }
  const scope = await prepareWorkerScope(brief, invocation.cwd, runtime);
  if (scope.scopeCheckError) throw Object.assign(new Error(`scopeCheckError: ${scope.scopeCheckError}`), { scopeCheckError: scope.scopeCheckError });
  if (hostRecordFile) await createCaptureFile(hostRecordFile, captureOwner);
  return { ...scope, ...(hostRecordFile ? { hostRecordFile, hostReceiptRoots } : {}) };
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

