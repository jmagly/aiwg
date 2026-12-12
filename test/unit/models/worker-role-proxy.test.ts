// Offline proxy controls; all connectors use disposable local fixtures.
import { createConnection, createServer } from 'node:net';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openRoleProxy, ROLE_PROXY_LIMITS } from '../../../tools/ralph-external/lib/worker-role-proxy.mjs';
import { parseRoleConnect, roleAddressAllowed, requireDirectRoleEgress } from '../../../tools/ralph-external/lib/worker-role-network-policy.mjs';
const cleanup: Array<() => unknown> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const fn of cleanup.splice(0).reverse()) await fn(); });
async function proxy(options: any = {}) {
  const root = await mkdtemp(join(tmpdir(), 'role-proxy-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  const result = await openRoleProxy(root, { environment: {}, ...options }); cleanup.push(() => result.close()); return result;
}
function raw(path: string, request: string | Buffer, end = false) {
  return new Promise<string>((resolve, reject) => {
    const socket = createConnection(path); let output = '';
    socket.on('error', error => { if (['EPIPE','ECONNRESET'].includes((error as any).code)) resolve(output); else reject(error); }); socket.on('data', chunk => { output += chunk; }); socket.on('close', () => resolve(output));
    socket.on('connect', () => { socket.write(request); if (end) socket.end(); });
  });
}
const request = (host = 'example.test') => `CONNECT ${host}:443 HTTP/1.1\r\nSecret: contents-must-not-be-audited\r\n\r\n`;
describe('role egress address policy', () => {
  it.each(['0.0.0.0', '0.2.3.4', '10.2.3.4', '100.64.0.1', '100.127.255.255', '127.0.0.1', '169.254.169.254',
    '192.88.99.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '224.0.0.1', '239.1.1.1', '255.255.255.255',
    '::', '::1', 'fe80::1', 'fc00::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '64:ff9b::a00:1', '64:ff9b:1::7f00:1', '2002:7f00:1::', '2001::1', 'fe80::1%eth0', 'invalid'])('refuses %s', address => {
    expect(roleAddressAllowed(address, {})).toBe(false);
  });
  it('allows global addresses only when absent from every host interface', () => {
    for (const address of ['93.184.216.34', '100.128.0.1', '172.32.0.1', '2606:4700::1111']) {
      expect(roleAddressAllowed(address, {})).toBe(true);
      expect(roleAddressAllowed(address, { eth0: [{ address }] })).toBe(false);
    }
    expect(roleAddressAllowed('2606:4700::1111', { eth0: [{ address: '2606:4700:0:0:0:0:0:1111' }] })).toBe(false);
  });
  it('accepts only bounded CONNECT authorities and refuses inherited upstream proxy variables', () => {
    expect(parseRoleConnect('CONNECT [2606:4700::1111]:443 HTTP/1.1')).toEqual({ host: '2606:4700::1111', port: 443 });
    for (const header of ['GET http://example.test/ HTTP/1.1', 'CONNECT user@example.test:443 HTTP/1.1',
      'CONNECT foo:0 HTTP/1.1', 'CONNECT foo:65536 HTTP/1.1', 'CONNECT foo:80 HTTP/2']) expect(() => parseRoleConnect(header)).toThrow();
    expect(() => requireDirectRoleEgress({ https_proxy: 'synthetic' })).toThrow('upstream proxies are unsupported');
    expect(() => requireDirectRoleEgress({ NO_PROXY: '*' })).not.toThrow();
  });
});
describe('bounded host CONNECT proxy', () => {
  it('refuses private, host-interface and mixed answers before connecting, with bounded content-free audits', async () => {
    const connect = vi.fn(), audit = vi.fn(), resolve = vi.fn(async () => [{ address: '93.184.216.34' }, { address: '10.0.0.1' }]);
    const p = await proxy({ resolve, connect, audit, limits: { ...ROLE_PROXY_LIMITS, audit: 2 } });
    for (let i = 0; i < 4; i++) expect(await raw(p.path, request())).toContain('403');
    expect(connect).not.toHaveBeenCalled(); expect(audit).toHaveBeenCalledTimes(2);
    expect(audit.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ event: 'role-egress-refused', host: 'example.test', port: 443 }]));
    expect((await stat(p.path)).mode & 0o777).toBe(0o600);
  });
  it('pins one checked DNS result, tunnels early bytes, and checks fresh answers on each connection (rebinding)', async () => {
    const server = createServer(socket => { socket.on('error', () => {}); socket.on('data', chunk => socket.end(chunk)); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
    const resolve = vi.fn().mockResolvedValueOnce([{ address: '93.184.216.34' }]).mockResolvedValue([{ address: '127.0.0.1' }]);
    const connect = vi.fn((options: any) => { expect(options.host).toBe('93.184.216.34'); expect(options.family).toBe(4);
      return createConnection({ host: '127.0.0.1', port: (server.address() as any).port }); });
    const p = await proxy({ resolve, connect, audit: () => {} });
    expect(await raw(p.path, request() + 'offline-bytes')).toContain('200 Connection Established\r\n\r\noffline-bytes');
    expect(await raw(p.path, request())).toContain('403');
    expect(resolve).toHaveBeenCalledTimes(2); expect(connect).toHaveBeenCalledTimes(1);
    expect(await raw(p.path, request('127.0.0.1'))).toContain('403'); expect(resolve).toHaveBeenCalledTimes(2);
  });
  it('bounds oversized headers, slow headers, stalled DNS, idle tunnels and excess connections', async () => {
    const limits = { ...ROLE_PROXY_LIMITS, headerMs: 40, connectMs: 40, idleMs: 100, connections: 1 };
    const p = await proxy({ limits, resolve: () => new Promise(() => {}), audit: () => {} });
    expect(await raw(p.path, Buffer.alloc(8193, 'x'))).toContain('431');
    expect(await raw(p.path, 'CONNECT')).toContain('408');
    expect(await raw(p.path, request())).toContain('504');
    expect(await raw(p.path, request())).toBe(''); // timed-out DNS work still counts
    const p2 = await proxy({ limits });
    const first = createConnection(p2.path); first.resume(); first.on('error', () => {});
    const firstClosed = new Promise<void>(resolve => first.once('close', resolve)); cleanup.push(() => first.destroy());
    await new Promise<void>(resolve => first.once('connect', resolve));
    expect(await raw(p2.path, '')).toBe('');
    await firstClosed;
    expect(await raw(p2.path, 'GET http://example.test/ HTTP/1.1\r\n\r\n')).toContain('405');
  });
  it('refuses empty/invalid DNS, resolver and connector failures without leaking details', async () => {
    for (const options of [{ resolve: async () => [] }, { resolve: async () => [{ address: 'invalid' }] },
      { resolve: async () => { throw new Error('secret resolver contents'); } },
      { resolve: async () => [{ address: '93.184.216.34' }], connect: () => { throw new Error('secret connector contents'); } }]) {
      const p = await proxy({ ...options, audit: () => {} });
      const reply = await raw(p.path, request()); expect(reply).toMatch(/403|502/); expect(reply).not.toContain('secret');
    }
  });
  it('cleans failed listener setup, audits only an authority by default and cancels expired DNS work after a client disconnect', async () => {
    const root = await mkdtemp(join(tmpdir(), 'role-proxy-start-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
    await expect(openRoleProxy(join(root, 'missing'), { environment: {} })).rejects.toThrow();
    const defaultAudit = await openRoleProxy(root); cleanup.push(() => defaultAudit.close());
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await raw(defaultAudit.path, request('127.0.0.1'))).toContain('403');
    expect(write).toHaveBeenCalledWith(JSON.stringify({ event: 'role-egress-refused', host: '127.0.0.1', port: 443 }) + '\n');
    let finish!: (value: any) => void;
    const resolve = vi.fn(() => new Promise(done => { finish = done; })), connect = vi.fn();
    const p = await proxy({ resolve, connect, limits: { ...ROLE_PROXY_LIMITS, connectMs: 40 } });
    const socket = createConnection(p.path); socket.on('error', () => {});
    await new Promise<void>(done => socket.once('connect', done)); socket.write(request());
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce()); socket.destroy();
    // A FIN is a legitimate request half-close; cancellation follows the connect deadline.
    await new Promise(done => setTimeout(done, 60)); finish([{ address: '93.184.216.34' }]);
    await new Promise(done => setTimeout(done, 10)); expect(connect).not.toHaveBeenCalled();
  });

});
