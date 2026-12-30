// Offline transport test: no vendor, real user manager or user settings.
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), prepare: vi.fn() }));
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawn: mocks.spawn }));
vi.mock('../../../tools/ralph-external/lib/worker-role-boundary.mjs', () => ({ prepareRoleBoundary: mocks.prepare }));
vi.mock('../../../tools/ralph-external/session-launcher.mjs', () => ({ publishWorkerRecord: vi.fn(), stableTaskChainDigest: vi.fn() }));
vi.mock('../../../tools/ralph-external/lib/worker-isolation.mjs', async original => ({
  ...await original<typeof import('../../../tools/ralph-external/lib/worker-isolation.mjs')>(),
  resolveManagerEnvNames: () => [], proposeWorkerUnitName: (name: string) => `aiwg-fixture-${name}`,
}));
vi.mock('../../../tools/ralph-external/lib/systemd-client.mjs', async original => ({
  ...await original<typeof import('../../../tools/ralph-external/lib/systemd-client.mjs')>(),
  resolveSystemdRun: () => '/fixture/systemd-run',
}));
import { executeRoleShellWorker } from '../../../tools/ralph-external/lib/worker-shell-capture.mjs';

const invocation = { accessRole: { name: 'research' }, argv: ['/fixture/claude', '--print'], cwd: '/worker', envNames: [] };
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });
describe('role shell handoff uses the existing systemd builder', () => {
  it('passes guard connections to the systemd client without adding unit environment grants', async () => {
    const connections = { XDG_RUNTIME_DIR: '/synthetic/runtime', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/synthetic/bus',
      SYSTEMD_BUS_ADDRESS: 'unix:path=/synthetic/systemd' };
    for (const [name, value] of Object.entries(connections)) vi.stubEnv(name, value);
    const child = new EventEmitter(); mocks.spawn.mockReturnValue(child);
    mocks.prepare.mockResolvedValue({ properties: ['RuntimeMaxSec=15s'], argv: ['/fixture/role-exec'] });
    const running = executeRoleShellWorker(invocation);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
    const [, args, options] = mocks.spawn.mock.calls[0];
    expect(options.env).toMatchObject(connections);
    for (const [name, value] of Object.entries(connections)) {
      expect(args).not.toContain(`--setenv=${name}`);
      expect(args.join(' ')).not.toContain(value);
    }
    expect(invocation.envNames).toEqual([]);
    child.emit('close', 0); expect(await running).toBe(0);
  });
  it('uses distinct unit names for concurrent workers with the same role', async () => {
    const children = [new EventEmitter(), new EventEmitter()];
    mocks.spawn.mockReturnValueOnce(children[0]).mockReturnValueOnce(children[1]); mocks.prepare.mockResolvedValue({ properties: ['RuntimeMaxSec=15s'], argv: ['/fixture/node', '/fixture/role-exec', '/fixture/args', 'sha256:bound'] });
    const running = [executeRoleShellWorker(invocation), executeRoleShellWorker(invocation)];
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(2));
    const names = mocks.spawn.mock.calls.map(([, args]) => args.find((arg: string) => arg.startsWith('--unit=')));
    expect(names[0]).not.toBe(names[1]);
    for (const child of children) child.emit('close', 0);
    expect(await Promise.all(running)).toEqual([0, 0]);
  });
  it.each([[0, 0], [null, 1]])('forwards confinement and maps terminal code %s to %s', async (code, expected) => {
    const child = new EventEmitter(); mocks.spawn.mockReturnValue(child);
    mocks.prepare.mockResolvedValue({ properties: ['RuntimeMaxSec=15s'], argv: ['/fixture/node', '/fixture/role-exec', '/fixture/args', 'sha256:bound'] });
    const running = executeRoleShellWorker(invocation);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
    const [command, args, options] = mocks.spawn.mock.calls[0];
    expect(command).toBe('/fixture/systemd-run');
    for (const property of ['RuntimeMaxSec=15s', 'KillMode=control-group']) expect(args).toContain(property);
    expect(args.slice(-4)).toEqual(['/fixture/node', '/fixture/role-exec', '/fixture/args', 'sha256:bound']); expect(options.stdio).toBe('inherit');
    child.emit('close', code); expect(await running).toBe(expected);
  });
  it('refuses before spawning when authorization or the namespace probe refuses', async () => {
    mocks.prepare.mockRejectedValue(new Error("Role 'research': ISOLATION_UNAVAILABLE: fixture"));
    await expect(executeRoleShellWorker(invocation)).rejects.toThrow("Role 'research': ISOLATION_UNAVAILABLE");
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
  it('propagates failure to submit the unit', async () => {
    const child = new EventEmitter(); mocks.spawn.mockReturnValue(child); mocks.prepare.mockResolvedValue({ properties: ['RuntimeMaxSec=15s'], argv: ['/fixture/node', '/fixture/role-exec', '/fixture/args', 'sha256:bound'] });
    const running = executeRoleShellWorker(invocation);
    const rejected = expect(running).rejects.toThrow('unit submission failed');
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce()); child.emit('error', new Error('unit submission failed'));
    await rejected;
  });
});
