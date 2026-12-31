// Trusted host bootstrap: verified options enter memory and leave disk before launch.
import { openSync, fstatSync, readFileSync, closeSync, constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { VERIFIER_BWRAP } from './verification-bwrap.mjs';
import { importImpl } from '../../_resolve-impl.mjs';
import { openRoleDecisionChannel, ROLE_SOCKET_SOURCE, ROLE_SOCKET_TARGET } from './worker-role-channel.mjs';
import { ROLE_PROXY_SOURCE, ROLE_PROXY_TARGET } from './worker-role-network-policy.mjs';
import { openRoleProxy } from './worker-role-proxy.mjs';
import { discardRoleArguments } from './worker-role-lifecycle.mjs';
import { roleSignalForwarder, roleExitStatus, roleSignalExitCode } from './worker-role-signals.mjs';
import { readRoleHookContext, runWorkerRoleHook } from './worker-role-hook.mjs';
const { signalChild } = await importImpl(import.meta.url, 'process/signal-child.mjs');

export function readRoleArguments(path, expected) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > 64 * 1024 * 1024) throw new Error('Unsafe role argument file');
    const bytes = readFileSync(fd);
    if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== expected) throw new Error('Role argument digest mismatch');
    return bytes;
  } finally {
    if (fd !== undefined) closeSync(fd);
    discardRoleArguments(path);
  }
}
function startRoleBwrap(bytes, spawnChild, socketPath, proxyPath) {
  const args = bytes.toString('utf8').split('\0'); args.pop();
  const command = args.indexOf('--');
  if (command < 0 || !args[command + 1]?.startsWith('/')) throw new Error('Role argument command missing');
  if (command > 8900) throw new Error('ROLE_GRANT_LIMIT: installed bwrap argument ceiling; large per-file role workspaces are unavailable');
  for (const [source, target, path] of [[ROLE_SOCKET_SOURCE, ROLE_SOCKET_TARGET, socketPath], [ROLE_PROXY_SOURCE, ROLE_PROXY_TARGET, proxyPath]]) {
    if (path) {
      const index = args.indexOf(source);
      if (index < 0 || args.lastIndexOf(source) !== index || args[index - 1] !== '--ro-bind'
        || args[index + 1] !== target) throw new Error('Role authorization/proxy socket grant missing');
      args[index] = path;
    } else if (args.includes(source)) throw new Error('Role authorization/proxy host required');
  }
  // Feed verified bytes, rather than a mutable host inode.
  const child = spawnChild(VERIFIER_BWRAP, ['--args', '3', ...args.slice(command)], {
    stdio: ['inherit', 'inherit', 'inherit', 'pipe'], env: { PATH: '/usr/bin:/bin' } });
  child.stdio[3].on('error', () => {});
  child.stdio[3].end(Buffer.from(args.join('\0') + '\0'));
  return child;
}
export function launchRoleBwrap(path, expected, spawnChild = spawn, socketPath, proxyPath) {
  return startRoleBwrap(readRoleArguments(path, expected), spawnChild, socketPath, proxyPath);
}
export async function workerRoleExecCommand(args, errors = process.stderr, { spawnChild = spawn, proxyOptions,
  propagateSignal = signal => process.kill(process.pid, signal) } = {}) {
  let channel, proxy, child, forward, received, reportedExit, terminationSignal, exitCode;
  const handlers = [];
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    const handler = () => { received = signal; if (child && !forward?.(signal)) signalChild(child, signal); };
    process.on(signal, handler); handlers.push([signal, handler]);
  }
  try {
    const [path, expected, encoded] = args;
    // Consume even when context verification, channel creation or spawn fails.
    const bytes = path ? readRoleArguments(path, expected) : undefined;
    if (!encoded) throw new Error('Role launch context required');
    const context = await readRoleHookContext(encoded, `sha256:${createHash('sha256').update(encoded).digest('hex')}`);
    const { recheckWorkerRoleBinding } = await importImpl(import.meta.url, 'roles/worker.js');
    await recheckWorkerRoleBinding(context);
    if (`sha256:${createHash('sha256').update(readFileSync(context.briefPath)).digest('hex')}` !== context.briefDigest) throw new Error('Role brief changed before launch');
    channel = await openRoleDecisionChannel((payload, signal, deadline) => {
      const status = roleExitStatus(payload);
      if (status) { reportedExit = status; return { decision: 'allow', reason: 'Role exit status received' }; }
      return runWorkerRoleHook(context, payload, { host: true, signal, deadline });
    });
    if (context.permissions?.network !== 'deny') proxy = await openRoleProxy(dirname(channel.path), proxyOptions);
    else errors.write(`Role '${context.accessRole.name}': network denied includes the vendor model endpoint; real model calls cannot run (no vendor exception)\n`);
    if (received) { terminationSignal = received; throw new Error('Launch interrupted before vendor start'); }
    child = startRoleBwrap(bytes, spawnChild, channel.path, proxy?.path);
    forward = roleSignalForwarder(child);
    const status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); });
    terminationSignal = status.signal || (reportedExit?.signal && status.code === roleSignalExitCode(reportedExit.signal) ? reportedExit.signal : undefined);
    exitCode = status.code ?? 1;
  } catch (error) {
    errors.write(`Role bwrap launch refused: ${error.message}\n`); exitCode = 1;
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
    await proxy?.close();
    await channel?.close();
  }
  if (terminationSignal) propagateSignal(terminationSignal);
  return exitCode;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await workerRoleExecCommand(process.argv.slice(2));
