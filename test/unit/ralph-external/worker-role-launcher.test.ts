// Controller/transport propagation only. Trusted role preparation is a stand-in;
// signed bundle and real namespace-probe refusals have their own owning tests.
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { workerInvocationFixture } from '../../fixtures/worker-single-invocation.js';
import { systemdClientFixture } from '../../fixtures/systemd-client.js';
import { rm } from '../../helpers/worker-capture-cleanup.mjs';
import { ScopedFailureBreaker } from '../../../tools/ralph-external/lib/consecutive-failure-circuit-breaker.mjs';
import { planDirectWorkerLaunch } from '../../../tools/ralph-external/session-launcher.mjs';

const hooks = vi.hoisted(() => ({ prepare: vi.fn(), attach: false,
  role: { name: 'research', digest: 'sha256:' + 'a'.repeat(64), bundlePath: '/fixture/bundle',
    bundleDigest: 'sha256:' + 'b'.repeat(64), assignment: { agent: 'reader', repo: 'example/repo', environment: 'local' } } }));
vi.mock('../../../tools/ralph-external/lib/worker-role-boundary.mjs', () => ({ prepareRoleBoundary: hooks.prepare, requireRoleIsolation: vi.fn() }));
vi.mock('../../../tools/ralph-external/lib/worker-authorization.mjs', () => ({
  validateWorkerLaunchAuthorization: async () => {}, workerAuthorizationEvidence: () => ({}),
}));
vi.mock('../../../tools/_resolve-impl.mjs', async original => {
  const actual = await original<typeof import('../../../tools/_resolve-impl.mjs')>();
  return { ...actual, importImpl: async (caller: string, name: string) => {
    if (name !== 'serve/worker-invocation.js') return actual.importImpl(caller, name);
    const owner = await import('../../../src/serve/worker-invocation.js');
    return { ...owner, revalidateWorkerInvocationPlan: async (...args: Parameters<typeof owner.revalidateWorkerInvocationPlan>) => {
      const invocation = await owner.revalidateWorkerInvocationPlan(...args);
      return hooks.attach ? { ...invocation, accessRole: hooks.role } : invocation;
    } };
  } };
});
const roots: string[] = [], breakers: ScopedFailureBreaker[] = [];
afterEach(async () => {
  hooks.attach = false; vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllEnvs(); properties.argumentPath = '';
  for (const breaker of breakers.splice(0)) breaker.destroy();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const properties = { argumentPath: '', properties: ['RuntimeMaxSec=30s'], argv: ['/fixture/node', '/fixture/role-exec', '/fixture/args', 'sha256:bound'] };
function childStandIn(final: string) {
  const child: any = new EventEmitter(); child.pid = 2147483646;
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.unref = () => {};
  child.kill = vi.fn(() => true); child.exitCode = null; child.signalCode = null;
  setImmediate(() => {
    const result = { summary: 'Synthetic result.' }; writeFileSync(final, JSON.stringify(result));
    child.stdout.end(JSON.stringify({ type: 'result', result }) + '\n'); child.stderr.end();
    child.exitCode = 0; child.emit('exit', 0, null); child.emit('close', 0, null);
  });
  return child;
}

describe('role confinement reaches existing launcher paths', () => {
  it.each([false, true])('forwards role properties in the one-shot launcher, recovery=%s', async recovery => {
    const clients = systemdClientFixture(); roots.push(clients.root); vi.stubEnv('PATH', clients.root);
    const f = await workerInvocationFixture({}, { roots, breakers });
    properties.argumentPath = f.final + '.args'; writeFileSync(properties.argumentPath, 'synthetic environment');
    hooks.attach = true; hooks.prepare.mockResolvedValue(properties);
    const launch = vi.fn(() => ({ mode: 'systemd-unit', unit: 'aiwg-fixture-role', child: childStandIn(f.final) }));
    const result = await f.launch({ ...(recovery ? {} : { scopedBreaker: null }),
      isolation: { mode: 'systemd-unit' }, probeNativeSandbox: async () => ({ ok: true }), launchIsolated: launch,
      isolationStatus: () => ({ active: false, cgroupEmpty: true, execMainCode: 1, execMainStatus: 0, result: 'success' }) });
    expect(result.exitCode).toBe(0); expect(existsSync(properties.argumentPath)).toBe(false); expect(hooks.prepare).toHaveBeenCalledOnce();
    expect(hooks.prepare.mock.calls[0][1].envNames).toContain('AIWG_WORKER_INVOCATION_ID');
    expect(hooks.prepare.mock.calls[0][1].env.AIWG_WORKER_INVOCATION_ID).toEqual(expect.any(String));
    expect(launch.mock.calls[0][0]).toMatchObject({ roleProperties: properties });
  });
  it('forwards a prepared role boundary through standalone dispatch and refuses preparation failure before submission', async () => {
    const clients = systemdClientFixture(); roots.push(clients.root); vi.stubEnv('PATH', clients.root);
    const calls: string[][] = [];
    const spawn = vi.fn((binary: string, args: string[]) => {
      calls.push([binary, ...args]); return { status: 0, stdout: path.basename(binary) === 'systemctl' ? '4242\n' : '', stderr: '' };
    });
    const options: any = { invocation: { accessRole: hooks.role, argv: ['/fixture/worker'], selected: { cli: 'fixture' } },
      name: 'role-standalone', memoryMaxGb: 1, config: { parallelism: { worker_dispatch: false } },
      isolation: { mode: 'systemd-unit' }, spawn, proposeUnit: () => 'aiwg-fixture-role-standalone' };
    hooks.prepare.mockResolvedValue(properties);
    expect(await planDirectWorkerLaunch(options)).toMatchObject({ launched: true, mode: 'systemd-unit' });
    const submitted = calls.find(call => call[0] === clients.binary)!;
    for (const property of properties.properties) expect(submitted).toContain(property);
    expect(await planDirectWorkerLaunch({ ...options, invocation: undefined, command: '/fixture/worker' })).toMatchObject({ launched: true });
    spawn.mockClear(); hooks.prepare.mockRejectedValue(new Error("Role 'research': ISOLATION_UNAVAILABLE"));
    await expect(planDirectWorkerLaunch(options)).rejects.toThrow("Role 'research': ISOLATION_UNAVAILABLE");
    expect(spawn).not.toHaveBeenCalled();
  });
});
