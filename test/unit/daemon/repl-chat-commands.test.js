import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { REPLChat } from '../../../tools/daemon/repl-chat.mjs';

// Mock child_process
vi.mock('node:child_process', () => {
  return {
    spawn: vi.fn(),
  };
});

describe('REPLChat', () => {
  let replChat;
  let mockSpawn;
  let outputCapture;

  beforeEach(async () => {
    // Import spawn mock
    const childProcess = await import('node:child_process');
    mockSpawn = childProcess.spawn;
    mockSpawn.mockClear();

    // Setup output capture
    outputCapture = [];
    const outputHandler = (text) => outputCapture.push(text);

    replChat = new REPLChat({ outputHandler });
  });

  afterEach(() => {
    if (replChat.running) {
      replChat.stop();
    }
    vi.clearAllMocks();
  });

  describe('_handleCommand', () => {
    beforeEach(async () => {
      await replChat.start();
      outputCapture = [];
    });

    it('should handle /quit command', () => {
      const stoppedSpy = vi.fn();
      replChat.on('stopped', stoppedSpy);

      replChat._handleCommand('/quit');

      expect(replChat.running).toBe(false);
      expect(stoppedSpy).toHaveBeenCalledTimes(1);
    });

    it('should handle /exit command', () => {
      const stoppedSpy = vi.fn();
      replChat.on('stopped', stoppedSpy);

      replChat._handleCommand('/exit');

      expect(replChat.running).toBe(false);
      expect(stoppedSpy).toHaveBeenCalledTimes(1);
    });

    it('should handle /cancel with active process', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockProc.kill = vi.fn();
      mockSpawn.mockReturnValue(mockProc);

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();
      outputCapture = [];

      replChat._handleCommand('/cancel');

      expect(mockProc.kill).toHaveBeenCalledWith('SIGTERM');
      expect(outputCapture.some(line => line.includes('Cancelled'))).toBe(true);

      // Clean up
      mockProc.emit('exit', null, 'SIGTERM');
      await messagePromise;
    });

    it('should handle /cancel without active process', () => {
      replChat._handleCommand('/cancel');

      expect(outputCapture.some(line => line.includes('No active process to cancel'))).toBe(true);
    });

    it('should handle /status without supervisor', () => {
      replChat._handleCommand('/status');

      const output = outputCapture.join('\n');
      expect(output).toContain('--- Status ---');
      expect(output).toContain('Running: true');
      expect(output).toContain('Processing: false');
      expect(output).toContain('Queue: 0 message(s)');
      expect(output).toContain('History: 0 entries');
    });

    it('should handle /status with supervisor', () => {
      const supervisor = {
        getStatus: vi.fn(() => ({
          running: 2,
          queued: 3,
        })),
      };
      replChat.supervisor = supervisor;

      replChat._handleCommand('/status');

      const output = outputCapture.join('\n');
      expect(output).toContain('Agents running: 2');
      expect(output).toContain('Agents queued: 3');
      expect(supervisor.getStatus).toHaveBeenCalledTimes(1);
    });

    it('should handle /history with entries', () => {
      replChat.history.push({ role: 'user', content: 'msg1', timestamp: new Date().toISOString() });
      replChat.history.push({ role: 'assistant', content: 'response1', timestamp: new Date().toISOString() });
      outputCapture = [];

      replChat._handleCommand('/history');

      const output = outputCapture.join('');
      expect(output).toContain('[You] msg1');
      expect(output).toContain('[AI] response1');
    });

    it('should handle /history when empty', () => {
      replChat._handleCommand('/history');

      expect(outputCapture.some(line => line.includes('No chat history'))).toBe(true);
    });

    it('should handle /tasks without supervisor', () => {
      replChat._handleCommand('/tasks');

      expect(outputCapture.some(line => line.includes('No agent supervisor available'))).toBe(true);
    });

    it('should handle /tasks with supervisor and no tasks', () => {
      const supervisor = {
        getStatus: vi.fn(() => ({
          running: 0,
          queued: 0,
          tasks: {
            running: [],
            queued: [],
          },
        })),
      };
      replChat.supervisor = supervisor;

      replChat._handleCommand('/tasks');

      expect(outputCapture.some(line => line.includes('No active tasks'))).toBe(true);
    });

    it('should handle /tasks with supervisor and active tasks', () => {
      const supervisor = {
        getStatus: vi.fn(() => ({
          running: 1,
          queued: 2,
          tasks: {
            running: [{ id: 'task-1', prompt: 'running task', pid: 1234 }],
            queued: [
              { id: 'task-2', prompt: 'queued task 1' },
              { id: 'task-3', prompt: 'queued task 2' },
            ],
          },
        })),
      };
      replChat.supervisor = supervisor;

      replChat._handleCommand('/tasks');

      const output = outputCapture.join('\n');
      expect(output).toContain('Running:');
      expect(output).toContain('task-1: running task (PID 1234)');
      expect(output).toContain('Queued:');
      expect(output).toContain('task-2: queued task 1');
      expect(output).toContain('task-3: queued task 2');
    });

    it('should handle /run without supervisor', () => {
      replChat._handleCommand('/run test prompt');

      expect(outputCapture.some(line => line.includes('No agent supervisor available'))).toBe(true);
    });

    it('should handle /run with missing prompt', () => {
      const supervisor = {
        submit: vi.fn(),
      };
      replChat.supervisor = supervisor;

      replChat._handleCommand('/run');

      expect(outputCapture.some(line => line.includes('Usage: /run <prompt>'))).toBe(true);
      expect(supervisor.submit).not.toHaveBeenCalled();
    });

    it('should handle /run with prompt', () => {
      const supervisor = {
        submit: vi.fn(() => ({ id: 'task-123' })),
      };
      replChat.supervisor = supervisor;

      replChat._handleCommand('/run test prompt here');

      expect(supervisor.submit).toHaveBeenCalledWith('test prompt here');
      expect(outputCapture.some(line => line.includes('Task submitted: task-123'))).toBe(true);
    });

    it('should handle /help command', () => {
      replChat._handleCommand('/help');

      const output = outputCapture.join('\n');
      expect(output).toContain('--- Commands ---');
      expect(output).toContain('/help');
      expect(output).toContain('/status');
      expect(output).toContain('/history');
      expect(output).toContain('/tasks');
      expect(output).toContain('/run');
      expect(output).toContain('/cancel');
      expect(output).toContain('/quit');
    });

    it('should handle unknown command', () => {
      replChat._handleCommand('/unknown');

      expect(outputCapture.some(line => line.includes('Unknown command: /unknown'))).toBe(true);
    });

    it('should prompt after command when readline is active', () => {
      const rl = new EventEmitter();
      rl.setPrompt = vi.fn();
      rl.prompt = vi.fn();
      rl.close = vi.fn();

      replChat.readline = rl;
      rl.prompt.mockClear();

      replChat._handleCommand('/help');

      expect(rl.prompt).toHaveBeenCalledTimes(1);
    });
  });

});
