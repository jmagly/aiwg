/**
 * Unit tests for AgentSupervisor
 * @source @tools/daemon/agent-supervisor.mjs
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createMockProcess, createMockTaskStore } from '../../helpers/agents/supervisor-fixtures.js';
import { AgentSupervisor } from '../../../tools/daemon/agent-supervisor.mjs';

// Mock modules
vi.mock('node:child_process');

describe('AgentSupervisor', () => {
  let supervisor;
  let mockChildProcess;
  let mockTaskStore;

  beforeEach(async () => {
    vi.clearAllMocks();

    mockChildProcess = await import('node:child_process');
    mockTaskStore = createMockTaskStore();

    supervisor = new AgentSupervisor({
      maxConcurrency: 3,
      taskStore: mockTaskStore,
      agentCommand: 'claude',
      agentArgs: [],
      taskTimeout: 2 * 60 * 60 * 1000,
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (supervisor && !supervisor.shutdownInProgress) {
      await supervisor.shutdown(100);
    }
  });

  describe('shutdown', () => {
    let mockProc;

    beforeEach(() => {
      mockProc = createMockProcess();
      mockChildProcess.spawn = vi.fn(() => mockProc);
    });

    it('sets shutdownInProgress flag', async () => {
      vi.useFakeTimers();
      supervisor.submit('test');
      const shutdownPromise = supervisor.shutdown(5000);
      // Flag should be true while shutdown is in progress
      expect(supervisor.shutdownInProgress).toBe(true);
      // Complete the task to let shutdown finish
      mockProc.emit('exit', 0, null);
      vi.advanceTimersByTime(200);
      await shutdownPromise;
      vi.useRealTimers();
    });

    it('cancels queued tasks', async () => {
      supervisor.maxConcurrency = 0;

      const task1 = supervisor.submit('task1');
      const task2 = supervisor.submit('task2');

      await supervisor.shutdown(100);

      expect(supervisor.queue.length).toBe(0);
      expect(mockTaskStore.cancelTask).toHaveBeenCalledWith(task1.id);
      expect(mockTaskStore.cancelTask).toHaveBeenCalledWith(task2.id);
    });

    it('emits task:cancelled for queued tasks', async () => {
      supervisor.maxConcurrency = 0;
      const listener = vi.fn();
      supervisor.on('task:cancelled', listener);

      const task = supervisor.submit('test');

      await supervisor.shutdown(100);

      expect(listener).toHaveBeenCalledWith({
        taskId: task.id,
        reason: 'shutdown',
      });
    });

    it('waits for running tasks to complete', async () => {
      vi.useFakeTimers();

      supervisor.submit('test');

      const shutdownPromise = supervisor.shutdown(5000);

      // Simulate task completion
      mockProc.emit('exit', 0, null);

      // Advance to let check interval detect running.size === 0
      vi.advanceTimersByTime(200);

      await shutdownPromise;

      expect(supervisor.running.size).toBe(0);

      vi.useRealTimers();
    });

    it('force kills after timeout', async () => {
      vi.useFakeTimers();

      supervisor.submit('test');

      const shutdownPromise = supervisor.shutdown(1000);

      vi.advanceTimersByTime(1000);

      await shutdownPromise;

      expect(mockProc.kill).toHaveBeenCalledWith('SIGKILL');

      vi.useRealTimers();
    });

    it('marks force-killed tasks as failed', async () => {
      vi.useFakeTimers();

      const task = supervisor.submit('test');

      const shutdownPromise = supervisor.shutdown(500);

      vi.advanceTimersByTime(500);

      await shutdownPromise;

      expect(mockTaskStore.failTask).toHaveBeenCalledWith(
        task.id,
        'Killed during shutdown'
      );

      vi.useRealTimers();
    });

    it('is no-op when no running tasks', async () => {
      await expect(supervisor.shutdown(100)).resolves.not.toThrow();
    });

    it('clears shutdownInProgress after completion', async () => {
      await supervisor.shutdown(100);
      expect(supervisor.shutdownInProgress).toBe(false);
    });
  });

  describe('_runTask', () => {
    let mockProc;

    beforeEach(() => {
      mockProc = createMockProcess();
      mockChildProcess.spawn = vi.fn(() => mockProc);
    });

    it('spawns process with correct args', () => {
      supervisor.submit('test prompt');

      expect(mockChildProcess.spawn).toHaveBeenCalledWith(
        'claude',
        ['-p', 'test prompt'],
        expect.objectContaining({
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      );
    });

    it('adds --agent flag when task has agent', () => {
      supervisor.submit('test prompt', { agent: 'test-engineer' });

      expect(mockChildProcess.spawn).toHaveBeenCalledWith(
        'claude',
        ['-p', 'test prompt', '--agent', 'test-engineer'],
        expect.any(Object)
      );
    });

    it('calls taskStore.startTask', () => {
      const task = supervisor.submit('test');

      expect(mockTaskStore.startTask).toHaveBeenCalledWith(task.id, mockProc.pid);
    });

    it('emits task:started event', () => {
      const listener = vi.fn();
      supervisor.on('task:started', listener);

      supervisor.submit('test');

      expect(listener).toHaveBeenCalledWith({
        taskId: expect.any(String),
        pid: mockProc.pid,
      });
    });

    it('streams stdout', () => {
      const listener = vi.fn();
      supervisor.on('task:output', listener);

      supervisor.submit('test');

      mockProc.stdout.emit('data', Buffer.from('output line 1\n'));
      mockProc.stdout.emit('data', Buffer.from('output line 2\n'));

      expect(listener).toHaveBeenCalledWith({
        taskId: expect.any(String),
        chunk: 'output line 1\n',
        stream: 'stdout',
      });

      expect(listener).toHaveBeenCalledWith({
        taskId: expect.any(String),
        chunk: 'output line 2\n',
        stream: 'stdout',
      });
    });

    it('streams stderr', () => {
      const listener = vi.fn();
      supervisor.on('task:output', listener);

      supervisor.submit('test');

      mockProc.stderr.emit('data', Buffer.from('error message\n'));

      expect(listener).toHaveBeenCalledWith({
        taskId: expect.any(String),
        chunk: 'error message\n',
        stream: 'stderr',
      });
    });

    it('appends output to taskStore', () => {
      const task = supervisor.submit('test');

      mockProc.stdout.emit('data', Buffer.from('output'));

      expect(mockTaskStore.appendOutput).toHaveBeenCalledWith(task.id, 'output');
    });

    it('handles exit code 0 as completed', () => {
      const listener = vi.fn();
      supervisor.on('task:completed', listener);

      const task = supervisor.submit('test');

      mockProc.stdout.emit('data', Buffer.from('result'));
      mockProc.emit('exit', 0, null);

      expect(mockTaskStore.completeTask).toHaveBeenCalledWith(task.id, 'result');
      expect(listener).toHaveBeenCalledWith({
        taskId: task.id,
        result: 'result',
        duration: expect.any(Number),
      });
    });

    it('handles non-zero exit code as failed', () => {
      const listener = vi.fn();
      supervisor.on('task:failed', listener);

      const task = supervisor.submit('test');

      mockProc.stderr.emit('data', Buffer.from('error message'));
      mockProc.emit('exit', 1, null);

      expect(mockTaskStore.failTask).toHaveBeenCalledWith(task.id, 'error message');
      expect(listener).toHaveBeenCalledWith({
        taskId: task.id,
        error: 'error message',
        exitCode: 1,
      });
    });

    it('handles SIGTERM as cancelled', () => {
      const listener = vi.fn();
      supervisor.on('task:cancelled', listener);

      const task = supervisor.submit('test');

      mockProc.emit('exit', null, 'SIGTERM');

      expect(mockTaskStore.cancelTask).toHaveBeenCalledWith(task.id);
      expect(listener).toHaveBeenCalledWith({
        taskId: task.id,
        signal: 'SIGTERM',
      });
    });

    it('handles SIGKILL as cancelled', () => {
      const task = supervisor.submit('test');

      mockProc.emit('exit', null, 'SIGKILL');

      expect(mockTaskStore.cancelTask).toHaveBeenCalledWith(task.id);
    });

    it('handles process error events', () => {
      const listener = vi.fn();
      supervisor.on('task:failed', listener);

      const task = supervisor.submit('test');

      mockProc.emit('error', new Error('ENOENT'));

      expect(mockTaskStore.failTask).toHaveBeenCalledWith(task.id, 'ENOENT');
      expect(listener).toHaveBeenCalledWith({
        taskId: task.id,
        error: 'ENOENT',
      });
    });

    it('handles timeout', async () => {
      vi.useFakeTimers();

      const listener = vi.fn();
      supervisor.on('task:timeout', listener);

      const task = supervisor.submit('test');

      vi.advanceTimersByTime(supervisor.taskTimeout);

      expect(mockProc.kill).toHaveBeenCalledWith('SIGTERM');
      expect(mockTaskStore.failTask).toHaveBeenCalledWith(
        task.id,
        expect.stringContaining('timed out')
      );
      expect(listener).toHaveBeenCalledWith({ taskId: task.id });

      vi.useRealTimers();
    });

    it('removes from running map on exit', () => {
      const task = supervisor.submit('test');

      expect(supervisor.running.has(task.id)).toBe(true);

      mockProc.emit('exit', 0, null);

      expect(supervisor.running.has(task.id)).toBe(false);
    });

    it('triggers queue processing after task completes', () => {
      supervisor.maxConcurrency = 1;

      supervisor.submit('task1');
      supervisor.submit('task2');

      expect(supervisor.queue.length).toBe(1);

      mockProc.emit('exit', 0, null);

      // Should have processed next task
      expect(supervisor.queue.length).toBe(0);
    });
  });

});
