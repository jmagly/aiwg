// Test the in-namespace relay owner directly as well as through integration bwrap.
import { EventEmitter } from 'node:events';
import { createServer, createConnection } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { launchRoleNetwork } from '../../../tools/ralph-external/lib/worker-role-network-launch.mjs';
const cleanup: Array<() => unknown> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const fn of cleanup.splice(0).reverse()) await fn(); });
describe('role loopback relay owner', () => {
  it('relays bytes with exact argv/env and returns the vendor exit code', async () => {
    const root = await mkdtemp(join(tmpdir(), 'role-relay-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
    const path = join(root, 'proxy.sock'), server = createServer(socket => socket.pipe(socket));
    await new Promise<void>(resolve => server.listen(path, resolve)); cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
    const reportExit = vi.fn(), observed: Buffer[] = [];
    const spawnChild = vi.fn((command: string, argv: string[], options: any) => {
      expect(command).toBe('/vendor'); expect(argv).toEqual(['argument with spaces', '$()']); expect(options.stdio).toBe('inherit');
      const child: any = new EventEmitter(); child.pid = 2147483647;
      const env = options.env; for (const name of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy']) expect(env[name]).toBe(env.HTTPS_PROXY);
      expect(env.NO_PROXY).toBe(''); expect(env.no_proxy).toBe('');
      setImmediate(() => {
        const url = new URL(env.HTTPS_PROXY), socket = createConnection({ host: url.hostname, port: Number(url.port) });
        socket.on('data', chunk => { observed.push(chunk); socket.destroy(); child.emit('close', 29, null); });
        socket.on('connect', () => socket.write('offline-bytes'));
      });
      return child;
    });
    expect(await launchRoleNetwork(['/vendor','argument with spaces','$()'], { spawnChild, reportExit, connectRemote: () => createConnection(path) })).toBe(29);
    expect(Buffer.concat(observed).toString()).toBe('offline-bytes'); expect(reportExit).toHaveBeenCalledWith({ code: 29, signal: null });
  });
  it.each(['SIGTERM','SIGINT','SIGHUP'])('forwards %s and retains signal termination after closing its relay', async name => {
    const signal = vi.fn(), reportExit = vi.fn();
    const spawnChild = () => {
      const child: any = new EventEmitter(); child.pid = 2147483647;
      child.kill = vi.fn((value: string) => { expect(value).toBe(name); child.emit('close', null, name); });
      setImmediate(() => process.emit(name as any)); return child;
    };
    expect(await launchRoleNetwork(['/vendor'], { spawnChild, signal, reportExit })).toBe(1);
    expect(signal).toHaveBeenCalledWith(name); expect(reportExit).toHaveBeenCalledWith({ code: null, signal: name });
  });
  it('launches deny-network commands without proxy env or listener and rejects failed spawns', async () => {
    const reportExit = vi.fn();
    const spawnChild = (command: string, argv: string[], options: any) => {
      expect(command).toBe('/vendor'); expect(options.env.HTTPS_PROXY).toBeUndefined(); expect(options.env.NO_PROXY).toBeUndefined();
      const child: any = new EventEmitter(); child.pid = 0; setImmediate(() => child.emit('error', new Error('failed spawn'))); return child;
    };
    await expect(launchRoleNetwork(['--deny-network','/vendor'], { spawnChild, reportExit })).rejects.toThrow('failed spawn');
    expect(reportExit).not.toHaveBeenCalled();
  });
  it.each([[23, null], [null, 'SIGTERM']])('retains vendor status when its exit report fails (%s, %s)', async (code, name) => {
    let output = ''; const signal = vi.fn();
    const spawnChild = () => { const child: any = new EventEmitter(); setImmediate(() => child.emit('close', code, name)); return child; };
    expect(await launchRoleNetwork(['--deny-network', '/vendor'], { spawnChild, signal,
      reportExit: async () => { throw new Error('report failed'); }, errors: { write: (value: string) => { output += value; } } })).toBe(name ? 1 : code);
    expect(output).toBe('Role vendor exited; exit report failed\n');
    expect(output).not.toContain('before vendor start');
    if (name) expect(signal).toHaveBeenCalledWith(name);
  });

});
