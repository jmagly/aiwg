// Reserve raw shell outputs using the one-shot launcher's predecessor and capture owners.
import { prepareLaunchWorkerScope, workerScopeVerdict } from './worker-scope.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importImpl } from '../../_resolve-impl.mjs';
import { boundedPrivateRead, invocationRecordLimit, withWorkerPath } from './worker-inputs.mjs';
import { assertWorkerCapturePathsAvailable, createCaptureFile, serializeWorkerRecord, workerBillingRecord, WorkerCaptureOwner } from './worker-capture.mjs';
import { observeWorkerQuotaCapture } from './worker-quota-capture.mjs';
import { prepareWorkerRetry } from './worker-retry-evidence.mjs';
import { publishWorkerRecord, stableTaskChainDigest } from '../session-launcher.mjs';
import { spawn } from 'node:child_process';
import { prepareRoleBoundary } from './worker-role-boundary.mjs';
import { discardRoleArguments } from './worker-role-lifecycle.mjs';
import { buildWorkerIsolationArgs, resolveManagerEnvNames, proposeWorkerUnitName } from './worker-isolation.mjs';
import { buildSystemdClientEnv, resolveSystemdRun } from './systemd-client.mjs';

export async function executeRoleShellWorker(invocation) {
  const { requiresWorkerReceipt } = await importImpl(import.meta.url, 'models/worker-receipts.mjs');
  if (requiresWorkerReceipt(invocation.selected)) throw new Error('Role execution cannot provide required worker receipts');
  const boundary = await prepareRoleBoundary(invocation);
  try {
  const envNames = invocation.envNames;
  const argv = buildWorkerIsolationArgs({ unit: proposeWorkerUnitName(`role-${randomUUID()}-${invocation.accessRole.name}`),
    memoryMaxGb: 4, command: boundary.argv[0], args: boundary.argv.slice(1), cwd: invocation.cwd,
    envNames, managerEnvNames: resolveManagerEnvNames(), attached: true,
    extraProperties: boundary.properties });
  return await new Promise((resolve, reject) => {
    const child = spawn(resolveSystemdRun(), argv.slice(1), { stdio: 'inherit', env: buildSystemdClientEnv({ envNames }) });
    child.once('error', reject);
    child.once('close', code => resolve(code ?? 1));
  });
  } finally { discardRoleArguments(boundary.argumentPath); }
}

export async function reserveShellWorkerCapture({ request, invocation, paths }) {
  const { inspectWorkerPath: inspect } = await importImpl(import.meta.url, 'serve/worker-invocation-paths.js');
  const { checkWorkerAuthorization } = await importImpl(import.meta.url, 'serve/worker-authorization.js');
  await checkWorkerAuthorization(invocation, invocation.authorization);
  if (invocation.accessRole && invocation.finalPath !== paths.final) throw new Error('Role hook final path differs from capture');
  const writable = new Set();
  if (invocation.accessRole) {
    writable.add(paths.final);
    if (paths.lastMessage) {
      if (paths.lastMessage !== `${paths.final}.last-message`) throw new Error('Role last-message path differs from capture');
      writable.add(paths.lastMessage);
    }
  }
  const cwd = await realpath(invocation.cwd);
  const key = createHash('sha256').update(JSON.stringify([request.role, request.task, cwd])).digest('hex');
  const captureRoot = dirname(paths.final), runDir = join(captureRoot, `.shell-${key}`);
  const saved = { request: { ...request, workdir: cwd }, invocation };
  await prepareWorkerRetry({ runDir, captureRoot }, { saved, inspect, workerWritableRoots: [] });
  await assertWorkerCapturePathsAvailable(paths, inspect, { runDir, writableRoots: [] });
  for (const filename of Object.values(paths)) {
    if (await inspect(filename, 'output')) throw new Error('Fresh worker output paths are required');
    if (!await inspect(dirname(filename), 'directory')) throw new Error('Worker output parent is missing');
  }
  let brief;
  if (invocation.stdin !== 'closed' || paths.workerBrief || await inspect(invocation.briefPath, 'file')) {
    brief = await boundedPrivateRead(invocation.briefPath, 262144, inspect);
    if (`sha256:${createHash('sha256').update(brief).digest('hex')}` !== invocation.briefDigest) {
      throw new Error('Worker prompt digest changed; resolve again');
    }
  }
  const invocationId = randomUUID();
  const owner = new WorkerCaptureOwner({ runDir, paths, captures: {}, inspect, invocationId });
  let reserved = false;
  try {
    const scope = await prepareLaunchWorkerScope(brief, { ...invocation, cwd }, paths, runDir, owner);
    const record = { origin: 'shell-handoff', invocationId, ...(scope ? { scope } : {}),
      ...workerBillingRecord(invocation.selected, request.role),
      ...(invocation.authorization ? { authorizationBundleDigest: invocation.authorization.bundleDigest } : {}),
      cwd, selected: invocation.selected, prompt: { path: invocation.briefPath, digest: invocation.briefDigest },
      taskBindingDigest: await stableTaskChainDigest(request, invocation.briefDigest), paths };
    serializeWorkerRecord('invocation.json', record);
    // Reserve the task before creating outputs. Only a completed reservation
    // can hand off to the shell, which owns stdout/stderr under noclobber.
    await withWorkerPath(runDir, target => mkdir(target, { mode: 0o700 }));
    reserved = true;
    for (const filename of Object.values(paths)) {
      if (writable.has(filename)) await createCaptureFile(filename, owner);
      else await owner.reserveOutput(filename);
    }
    await publishWorkerRecord(runDir, 'invocation.json', record, inspect);
  } catch (error) {
    await owner.releaseFiles();
    if (reserved) await withWorkerPath(runDir, target => rmdir(target));
    throw error;
  }
}

export async function completeShellWorkerCapture({ request, invocation, paths, quotaScope }, exitCode) {
  const { inspectWorkerPath: inspect } = await importImpl(import.meta.url, 'serve/worker-invocation-paths.js');
  let verdict = {};
  // Legacy quota observers do not reserve a shell invocation record.
  if (request && paths.final) {
    const cwd = await realpath(invocation.cwd);
    const key = createHash('sha256').update(JSON.stringify([request.role, request.task, cwd])).digest('hex');
    const runDir = join(dirname(paths.final), `.shell-${key}`);
    const record = JSON.parse((await boundedPrivateRead(join(runDir, 'invocation.json'), invocationRecordLimit, inspect)).toString('utf8'));
    verdict = await workerScopeVerdict(record.scope, cwd);
    if (record.scope || record.authorizationBundleDigest) await publishWorkerRecord(runDir, 'final-evidence.json', {
      origin: 'shell-handoff', invocationId: record.invocationId, verified: false, ...verdict,
      ...(record.authorizationBundleDigest ? { authorizationBundleDigest: record.authorizationBundleDigest } : {}),
    }, inspect);
  }
  const observed = await observeWorkerQuotaCapture({ invocation, paths, quotaScope, exitCode, inspect });
  return observed || verdict.acceptableForIntegration === false ? exitCode || 1 : exitCode;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === '--execute-role') {
      process.exitCode = await executeRoleShellWorker(JSON.parse(process.argv[3]));
    } else {
    const binding = JSON.parse(process.argv[2]);
    if (process.argv[3] === '--complete') process.exitCode = await completeShellWorkerCapture(binding, Number(process.argv[4]));
    else await reserveShellWorkerCapture(binding);
    }
  }
  catch (error) { process.stderr.write(`Worker shell handoff refused: ${error.message}\n`); process.exitCode = 1; }
}
