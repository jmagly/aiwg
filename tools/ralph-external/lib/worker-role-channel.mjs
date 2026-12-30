// One private Unix socket per launch. Only raw vendor input crosses this channel.
import { createServer, createConnection } from 'node:net';
import { mkdtemp, chmod, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { roleLaunchPrefix } from './worker-role-lifecycle.mjs';

export const ROLE_SOCKET_TARGET = '/run/aiwg-role/authorization.sock';
export const ROLE_SOCKET_SOURCE = '/__aiwg_role_launch_socket__';
export const ROLE_MESSAGE_LIMIT = 262144;
export const ROLE_REQUEST_MS = 10000;
export const ROLE_CONNECTION_LIMIT = 8;
const unavailable = () => ({ decision: 'deny', reason: 'Role authorization channel unavailable' });
const validDecision = value => value && Object.keys(value).sort().join(',') === 'decision,reason'
  && ['allow', 'deny'].includes(value.decision) && typeof value.reason === 'string'
  && value.reason.length <= 1024 && !/[\x00-\x1f/]/.test(value.reason);
const parse = bytes => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

/** decide closes over a host-pinned launch context; the client cannot supply it.
 * Cancel queued decisions on timeout. An active signer still completes under its own deadline.
 */
export async function openRoleDecisionChannel(decide) {
  const directory = await mkdtemp(roleLaunchPrefix(tmpdir()));
  await chmod(directory, 0o700);
  const path = join(directory, 'decision.sock'), connections = new Set(), jobs = new Set();
  const server = createServer({ allowHalfOpen: true }, socket => {
    const reply = value => { if (!socket.destroyed) socket.end(JSON.stringify(value) + '\n', () => socket.destroy()); };
    socket.on('error', () => {});
    if (connections.size >= ROLE_CONNECTION_LIMIT) { reply(unavailable()); return; }
    connections.add(socket);
    let size = 0, finished = false;
    const finish = value => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      reply(validDecision(value) ? value : unavailable());
      // Bound peers which never read the denial/reply, too.
      socket.setTimeout(1000, () => socket.destroy());
    };
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); finish(unavailable()); }, ROLE_REQUEST_MS);
    socket.on('close', () => { controller.abort(); clearTimeout(timer); connections.delete(socket); });
    const chunks = [];
    socket.on('data', chunk => {
      if (finished) return;
      size += chunk.length;
      if (size > ROLE_MESSAGE_LIMIT) { finish(unavailable()); return; }
      chunks.push(chunk);
    });
    socket.on('end', () => {
      if (finished) return;
      let payload;
      try { payload = parse(Buffer.concat(chunks)); }
      catch { finish(unavailable()); return; }
      // No unbounded backlog: active work counts even if a peer disconnects.
      if (jobs.size >= ROLE_CONNECTION_LIMIT) { finish(unavailable()); return; }
      const job = Promise.resolve().then(() => decide(payload, controller.signal));
      jobs.add(job);
      job.then(finish, () => finish(unavailable())).finally(() => jobs.delete(job));
    });
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
    await chmod(path, 0o600);
  } catch (error) { server.close(); await rm(directory, { recursive: true, force: true }); throw error; }
  return { path, async close() {
    for (const socket of connections) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  } };
}

/** Errors reject so the vendor hook returns its blocking exit code 2. */
export async function requestRoleDecision(bytes, path = ROLE_SOCKET_TARGET) {
  if (bytes.length > ROLE_MESSAGE_LIMIT) throw new Error('Role hook input exceeds bound');
  return new Promise((resolve, reject) => {
    const socket = createConnection(path), chunks = [];
    let size = 0;
    const fail = () => { socket.destroy(); reject(new Error('Role authorization channel unavailable')); };
    const timer = setTimeout(fail, ROLE_REQUEST_MS + 2000);
    socket.on('close', () => { clearTimeout(timer); reject(new Error('Role authorization channel unavailable')); });
    socket.on('error', fail);
    socket.on('connect', () => socket.end(bytes));
    socket.on('data', chunk => {
      size += chunk.length;
      if (size > 4096) { fail(); return; }
      chunks.push(chunk);
    });
    socket.on('end', () => {
      try {
        const decision = parse(Buffer.concat(chunks));
        if (!validDecision(decision)) throw new Error('Invalid decision');
        resolve(decision);
      } catch { fail(); }
    });
  });
}
