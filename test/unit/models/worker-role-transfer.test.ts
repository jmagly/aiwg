// Local-only backpressure regressions: exercise each relay and the entire chain.
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { createConnection, createServer, Socket } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { openRoleProxy, ROLE_PROXY_LIMITS } from '../../../tools/ralph-external/lib/worker-role-proxy.mjs';
import { launchRoleNetwork } from '../../../tools/ralph-external/lib/worker-role-network-launch.mjs';
const body = Buffer.alloc(8 * 1024 * 1024, 0xa5);
const header = Buffer.from('HTTP/1.1 200 Connection Established\r\n\r\n');
const request = 'CONNECT fixture.test:443 HTTP/1.1\r\n\r\n';
async function slowRead(socket: Socket) {
  const chunks: Buffer[] = [];
  socket.on('data', chunk => { chunks.push(chunk); socket.pause(); setTimeout(() => socket.resume(), 2); });
  await once(socket, 'end'); return Buffer.concat(chunks);
}
async function throughChain(path: string, run: (connect: () => Socket) => Promise<void>) {
  const child: any = new EventEmitter(); child.pid = 2147483647;
  let work!: Promise<void>;
  await launchRoleNetwork(['/fixture'], { reportExit: async () => {},
    connectRemote: () => createConnection({ path, allowHalfOpen: true }),
    spawnChild: (_command: string, _args: string[], options: any) => {
      const url = new URL(options.env.HTTPS_PROXY);
      work = run(() => createConnection({ host: url.hostname, port: Number(url.port), allowHalfOpen: true }));
      void work.then(() => child.emit('close', 0, null), () => child.emit('close', 1, null));
      return child;
    } });
  await work;
}
describe('role tunnel lossless half closes', () => {
  it.each([false, true])('flushes 20 large slow downloads and uploads, full chain=%s', async chain => {
    const timeouts = vi.spyOn(Socket.prototype, 'setTimeout');
    const root = await mkdtemp(join(tmpdir(), 'role-transfer-'));
    let upload = false, responseFirst = false;
    const uploads: Promise<Buffer>[] = [];
    const server = createServer({ allowHalfOpen: true }, socket => {
      socket.on('error', () => {});
      if (!upload) { socket.resume(); socket.end(body); }
      else if (responseFirst) { uploads.push(slowRead(socket)); socket.end('response-first'); }
      else void slowRead(socket).then(bytes => socket.end(String(bytes.length)));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const proxy = await openRoleProxy(root, { environment: {}, interfaces: {},
      resolve: async () => [{ address: '93.184.216.34' }],
      connect: (options: any) => createConnection({ ...options, host: '127.0.0.1', port: (server.address() as any).port }) });
    try {
      expect(ROLE_PROXY_LIMITS.idleMs).toBe(600000);
      const exercise = async (connect: () => Socket) => {
        for (let i = 0; i < 20; i++) {
          upload = false;
          const socket = connect(); const received = slowRead(socket);
          socket.end(request); // request EOF must not prevent response flushing
          const bytes = await received;
          expect(bytes.length, `download ${i}`).toBe(header.length + body.length);
          expect(createHash('sha256').update(bytes).digest('hex')).toBe(createHash('sha256').update(header).update(body).digest('hex'));
        }
        for (let i = 0; i < 5; i++) {
          upload = true;
          const socket = connect(); const received = slowRead(socket);
          socket.write(request); socket.end(body);
          expect((await received).toString(), `upload ${i}`).toBe(header.toString() + body.length);
        }
        // Response EOF must also preserve a large upload still in flight.
        responseFirst = true;
        const socket = connect(); const received = slowRead(socket);
        socket.write(request); socket.end(body);
        expect((await received).toString()).toBe(header.toString() + 'response-first');
        const uploaded = await uploads[0];
        expect(uploaded.length).toBe(body.length);
        expect(createHash('sha256').update(uploaded).digest('hex')).toBe(createHash('sha256').update(body).digest('hex'));
      };
      if (chain) await throughChain(proxy.path, exercise);
      else await exercise(() => createConnection({ path: proxy.path, allowHalfOpen: true }));
      expect(timeouts.mock.calls.filter(([ms]) => ms === 600000).length).toBeGreaterThanOrEqual(chain ? 100 : 50);
      expect(timeouts.mock.calls.some(([ms]) => ms === 30000)).toBe(false);
    } finally {
      await proxy.close(); await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true }); timeouts.mockRestore();
    }
  }, 60000);
});
