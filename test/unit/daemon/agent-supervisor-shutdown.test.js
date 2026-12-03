import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { AgentSupervisor } from '../../../tools/daemon/agent-supervisor.mjs';

vi.mock('node:child_process');

function childProcess() {
  return Object.assign(new EventEmitter(), {
    pid: 12345,
    kill: vi.fn(() => true),
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('AgentSupervisor shutdown timer cleanup', () => {
  it.each(['natural completion', 'forced shutdown'])('clears timers after %s', async mode => {
    vi.useFakeTimers();
    const child = childProcess();
    vi.mocked(spawn).mockReturnValue(child);
    const supervisor = new AgentSupervisor();
    const events = vi.spyOn(supervisor, 'emit');
    const task = supervisor.submit('local mocked child only');
    events.mockClear();
    const pending = supervisor.shutdown(1000);
    if (mode === 'natural completion') child.emit('exit', 0, null);
    await vi.advanceTimersByTimeAsync(mode === 'natural completion' ? 100 : 1000);
    await pending;
    expect(supervisor.runningCount).toBe(0);
    expect(supervisor.shutdownInProgress).toBe(false);
    if (mode === 'natural completion') {
      expect(child.kill).not.toHaveBeenCalled();
      expect(events).toHaveBeenCalledExactlyOnceWith('task:completed', {
        taskId: task.id, result: '', duration: expect.any(Number),
      });
    } else {
      expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
      expect(events).not.toHaveBeenCalled();
    }
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(supervisor.taskTimeout);
    expect(child.kill).toHaveBeenCalledTimes(mode === 'natural completion' ? 0 : 1);
  });

  it('retains task timeout timing, SIGTERM, store failure and event during shutdown', async () => {
    vi.useFakeTimers();
    const child = childProcess();
    vi.mocked(spawn).mockReturnValue(child);
    const taskStore = {
      createTask: vi.fn(opts => ({ ...opts, id: 'timeout-task' })),
      startTask: vi.fn(), failTask: vi.fn(),
    };
    const supervisor = new AgentSupervisor({ taskTimeout: 250, taskStore });
    const timedOut = vi.fn();
    supervisor.on('task:timeout', timedOut);
    supervisor.submit('local timeout');
    const pending = supervisor.shutdown(1000);
    await vi.advanceTimersByTimeAsync(249);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    expect(taskStore.failTask).toHaveBeenCalledExactlyOnceWith('timeout-task', 'Task timed out after 250ms');
    expect(timedOut).toHaveBeenCalledExactlyOnceWith({ taskId: 'timeout-task' });
    await vi.advanceTimersByTimeAsync(50);
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  });
});
