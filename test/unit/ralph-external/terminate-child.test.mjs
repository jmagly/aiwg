import { spawn as mockSpawn } from 'child_process';
import { PassThrough } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionLauncher, terminateChildWithGrace } from '../../../tools/ralph-external/session-launcher.mjs';

import { signalChild } from '../../../src/process/signal-child.mjs';
import { ChildProcessTransport, __testOnlyDefaultCallMcpWorker as callMcpWorker } from '../../../src/mcp/tools/worker-invoke.mjs';
import { buildShellStopControl } from '../../../src/mcp/tools/worker-shell-control.mjs';
import { stopOverflowWorker } from '../../../tools/ralph-external/lib/worker-overflow.mjs';
import * as isolation from '../../../tools/ralph-external/lib/worker-isolation.mjs';
import * as launcherModule from '../../../tools/ralph-external/session-launcher.mjs';
import { isSafeWorkerGroupTarget } from '../../../tools/ralph-external/process-monitor.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

vi.mock('child_process', async importOriginal => {
  const original = await importOriginal();
  return { ...original, spawn: vi.fn() };
});
const { spawn } = await vi.importActual('node:child_process');
const roots = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function failedChild(pid = undefined) {
  return Object.assign(new EventEmitter(), { pid, killed: false, exitCode: null, signalCode: null,
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true) });
}

const launcherUrl = new URL('../../../tools/ralph-external/session-launcher.mjs', import.meta.url).href;

describe('single-child stop signal authority', () => {
  it.each([undefined, 0, -1, NaN, 1.5])('never calls kill with an invalid child PID (%s)', async pid => {
    const child = Object.assign(new EventEmitter(), {
      pid, exitCode: null, signalCode: null, kill: vi.fn(),
    });
    expect(await terminateChildWithGrace(child, { graceMs: 1 })).toEqual({ terminated: false });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('never signals a real failed spawn before its ENOENT event arrives', async () => {
    const child = spawn(fileURLToPath(new URL('missing-worker-binary', import.meta.url)), [], { stdio: 'ignore' });
    const closed = new Promise(resolve => child.once('close', resolve));
    const errors = [];
    child.on('error', error => errors.push(error.code));
    // Prevent the unsafe native call even when this regression fails.
    const kill = vi.spyOn(child, 'kill').mockReturnValue(false);
    try {
      expect(child.pid).toBeUndefined();
      expect(await terminateChildWithGrace(child, { graceMs: 1 })).toEqual({ terminated: false });
      expect(kill).not.toHaveBeenCalled();
      await closed;
      expect(errors).toEqual(['ENOENT']);
    } finally { kill.mockRestore(); }
  });

  it.skipIf(process.platform !== 'linux')('survives the native zero-PID failed-spawn window in an isolated group', async () => {
    // Zero freshly allocated native memory so the failed handle selects PID
    // zero consistently. detached confines the pre-fix group SIGTERM to this
    // subprocess; it must never reach Vitest's shared thread-pool process.
    const script = `
      import { spawn } from 'node:child_process';
      import { SessionLauncher, terminateChildWithGrace } from ${JSON.stringify(launcherUrl)};
      const keepAlive = setInterval(() => {}, 1000);
      const child = spawn('/nonexistent-aiwg-fixture-2915', [], { stdio: 'ignore' });
      child.on('error', () => {});
      const result = await terminateChildWithGrace(child, { graceMs: 1 });
      clearInterval(keepAlive);
      if (result.terminated !== false) process.exitCode = 1;
    `;
    const probe = spawn(process.execPath, ['--input-type=module', '-e', script], {
      detached: true, stdio: 'ignore',
      env: { ...process.env, GLIBC_TUNABLES: 'glibc.malloc.tcache_count=0', MALLOC_PERTURB_: '255' },
    });
    const watchdog = setTimeout(() => probe.kill('SIGKILL'), 10_000);
    try {
      const result = await new Promise((resolve, reject) => {
        probe.once('error', reject);
        probe.once('close', (code, signal) => resolve({ code, signal }));
      });
      expect(result).toEqual({ code: 0, signal: null });
    } finally { clearTimeout(watchdog); }
  });
});


describe('shared ChildProcess signal guard', () => {
  it.each([undefined, null, 0, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, '123'])('refuses PID %s without entering the native handle', pid => {
    const child = failedChild(pid);
    expect(signalChild(child, 'SIGTERM')).toBe(false);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('preserves delivered, refused and throwing native results for a positive PID', () => {
    const child = failedChild(123);
    expect(signalChild(child, 'SIGTERM')).toBe(true);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    child.kill.mockReturnValue(false);
    expect(signalChild(child, 'SIGKILL')).toBe(false);
    child.kill.mockImplementation(() => { throw new Error('signal failure'); });
    expect(() => signalChild(child)).toThrow('signal failure');
    expect(signalChild(null)).toBe(false);
    expect(signalChild(undefined)).toBe(false);
  });

  it('retains escalation when a valid-PID child refuses TERM delivery', async () => {
    vi.useFakeTimers();
    const child = failedChild(123);
    child.kill.mockReturnValue(false);
    const stopping = terminateChildWithGrace(child, { graceMs: 10 });
    await vi.advanceTimersByTimeAsync(110);
    expect(await stopping).toEqual({ terminated: false });
    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
  });

  it('rechecks PID before escalation', async () => {
    vi.useFakeTimers();
    const child = failedChild(123);
    const stopping = terminateChildWithGrace(child, { graceMs: 10 });
    child.pid = undefined;
    await vi.advanceTimersByTimeAsync(110);
    expect(await stopping).toEqual({ terminated: false });
    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
  });
});

describe.each([undefined, 0, -1, NaN])('failed-spawn signal paths (PID %s)', pid => {
  it('MCP default overflow termination remains uncertain', async () => {
    const child = failedChild(pid);
    const transport = new ChildProcessTransport(child);
    await transport.start();
    transport._overflow('OG_WORKER_MCP_FRAME_TOO_LARGE');
    expect(await transport._termination).toEqual({ termination: 'uncertain', diagnostic: 'OG_WORKER_MCP_STOP_UNCONFIRMED' });
    expect(child.kill).not.toHaveBeenCalled();
    expect(transport._closed).toBe(true);
  });

  it('MCP close refuses both TERM and KILL while retaining bounded completion', async () => {
    vi.useFakeTimers();
    const child = failedChild(pid);
    const transport = new ChildProcessTransport(child);
    const closing = transport.close();
    await vi.advanceTimersByTimeAsync(4000);
    await closing;
    expect(child.kill).not.toHaveBeenCalled();
    expect(transport._buffer).toBeUndefined();
  });

  it.each([false, true])('MCP cancellation fallback reports not delivered (recovery gated: %s)', async gated => {
    const child = failedChild(pid);
    const launch = { launched: true, mode: 'degraded', child };
    vi.spyOn(isolation, 'checkWorkerDispatch').mockReturnValue({ ok: true });
    vi.spyOn(isolation, 'launchIsolatedWorker').mockResolvedValue(launch);
    vi.spyOn(launcherModule, 'planDirectWorkerLaunch').mockResolvedValue(launch);
    const notification = vi.spyOn(Client.prototype, 'notification').mockRejectedValue(new Error('not connected'));
    vi.spyOn(Client.prototype, 'close').mockResolvedValue();
    let delivered;
    vi.spyOn(Client.prototype, 'connect').mockRejectedValue(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    const stopping = [];
    const result = await callMcpWorker({ serverRef: 'failed-spawn', tool: 'worker', timeoutSeconds: 1 }, { type: 'stdio', command: '/missing' }, {
      sessionIsolation: 'per-call', ...(gated ? { admission: { gated: true } } : {}),
      registerControl: control => { if (control) stopping.push(control.stop().then(value => { delivered = value; })); },
    });
    await Promise.all(stopping);
    expect(notification).toHaveBeenCalled();
    expect(delivered).toBe(false);
    expect(result.outcome).toBe('error');
    expect(result.error.code).toBe('ENOENT');
    expect(child.kill).not.toHaveBeenCalled();
  });

  it.each([false, true])('shell stop refuses delivery and remains uncertain without exit proof (owned group: %s)', async ownedGroup => {
    vi.useFakeTimers();
    const child = failedChild(pid);
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const control = buildShellStopControl({ launched: true, mode: 'degraded', child, ownedGroup }, {
      graceMs: 10, platform: 'darwin', recheckMaxAttempts: 0,
    });
    try {
      expect(await control.stop()).toBe(false);
      const result = control.stopAndConfirm();
      await vi.advanceTimersByTimeAsync(20);
      expect(await result).toMatchObject({ termination: 'uncertain' });
      expect(child.kill).not.toHaveBeenCalled();
      expect(kill).not.toHaveBeenCalled();
    } finally { control.dispose(); }
  });

  it.each(['darwin', 'win32', 'linux'])('overflow stop reports no delivery on %s', async platform => {
    const child = failedChild(pid);
    expect(await stopOverflowWorker({ mode: 'degraded', child }, { platform })).toEqual({
      termination: 'uncertain', delivered: false,
      diagnostic: platform === 'linux' ? 'OG_WORKER_MCP_STOP_UNCONFIRMED' : 'OG_WORKER_MCP_STOP_FAILED',
    });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it.each(['claude', 'omp'])('session timeout, escalation, close and explicit kill refuse the failed %s spawn', async provider => {
    const root = await mkdtemp(path.join(tmpdir(), 'failed-spawn-signals-'));
    roots.push(root);
    const child = failedChild(pid);
    mockSpawn.mockReturnValue(child);
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const launcher = new SessionLauncher();
    launcher.setProviderAdapter({ getName: () => provider, getBinary: () => '/missing',
      getEnvOverrides: () => ({}), buildSessionArgs: () => [], parseOutput: () => ({ success: false }) });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = launcher._launchSession({ prompt: 'test', workingDir: root,
      stdoutPath: path.join(root, 'stdout'), stderrPath: path.join(root, 'stderr'), timeoutMs: 10 });
    launcher.kill();
    await vi.advanceTimersByTimeAsync(6010);
    child.emit('close', -2);
    expect(await pending).toMatchObject({ exitCode: -2, timedOut: true });
    expect(child.kill).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(launcher.currentProcess).toBeNull();
    expect(isSafeWorkerGroupTarget(pid, { pgid: 123 })).toBe(false);
  });
});
