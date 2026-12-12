// Runs inside the private netns: one loopback relay and the unchanged vendor argv.
import { createServer, createConnection } from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { ROLE_PROXY_TARGET, proxyVariables } from './worker-role-network-policy.mjs';
import { requestRoleDecision } from './worker-role-channel.mjs';
import { importImpl } from '../../_resolve-impl.mjs';
const { signalChild } = await importImpl(import.meta.url, 'process/signal-child.mjs');
export async function launchRoleNetwork(argv, { spawnChild = spawn, signal = value => process.kill(process.pid, value),
  reportExit = status => requestRoleDecision(Buffer.from(JSON.stringify({ roleProcessExit: status }))),
  errors = process.stderr, connectRemote = () => createConnection({ path: ROLE_PROXY_TARGET, allowHalfOpen: true }) } = {}) {
  const network = argv[0] !== '--deny-network';
  if (!network) argv = argv.slice(1);
  const sockets = new Set(), remotes = new Set(), handlers = [];
  const server = createServer({ allowHalfOpen: true }, socket => {
    let remote;
    socket.on('error', () => remote?.destroy());
    if (sockets.size >= 16) { socket.destroy(); return; }
    sockets.add(socket);
    remote = connectRemote();
    remotes.add(remote); remote.once('close', () => remotes.delete(remote));
    remote.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    const abort = () => { socket.destroy(); remote.destroy(); };
    socket.setTimeout(600000, abort); remote.setTimeout(600000, abort);
    socket.pipe(remote); remote.pipe(socket);
  });
  let result;
  try {
    if (network) await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const proxy = network ? `http://127.0.0.1:${server.address().port}` : undefined;
    const env = { ...process.env, NO_PROXY: '', no_proxy: '' };
    for (const name of proxyVariables) { if (network) env[name] = proxy; else delete env[name]; }
    if (!network) { delete env.NO_PROXY; delete env.no_proxy; }
    const child = spawnChild(argv[0], argv.slice(1), { stdio: 'inherit', env });
    for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      const handler = () => signalChild(child, name);
      process.on(name, handler); handlers.push([name, handler]);
    }
    result = await new Promise((resolve, reject) => {
      child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal }));
    });
  } finally {
    for (const [name, handler] of handlers) process.off(name, handler);
    for (const socket of sockets) socket.destroy();
    for (const remote of remotes) remote.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
  try { await reportExit(result); }
  catch { errors.write('Role vendor exited; exit report failed\n'); }
  if (result.signal) { signal(result.signal); return 1; }
  return result.code;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await launchRoleNetwork(process.argv.slice(2)); }
  catch { process.stderr.write('Role network launcher failed before vendor start\n'); process.exitCode = 127; }
}
