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

  describe('_processMessage', () => {
    beforeEach(async () => {
      await replChat.start();
    });

    it('should spawn process with correct arguments', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const messagePromise = replChat.sendMessage('test message');
      await Promise.resolve();

      expect(mockSpawn).toHaveBeenCalledWith(
        'claude',
        ['-p', 'test message'],
        expect.objectContaining({
          stdio: ['ignore', 'pipe', 'pipe'],
          cwd: process.cwd(),
          env: expect.any(Object),
        })
      );

      // Clean up
      mockProc.emit('exit', 0);
      await messagePromise;
    });

    it('should emit processing:start event', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const startedSpy = vi.fn();
      replChat.on('processing:start', startedSpy);

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();

      expect(startedSpy).toHaveBeenCalledWith({
        message: 'test',
      });

      // Clean up
      mockProc.emit('exit', 0);
      await messagePromise;
    });

    it('should stream stdout to output', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();
      outputCapture = [];

      mockProc.stdout.emit('data', Buffer.from('line 1\n'));
      mockProc.stdout.emit('data', Buffer.from('line 2\n'));

      expect(outputCapture).toContain('line 1\n');
      expect(outputCapture).toContain('line 2\n');

      // Clean up
      mockProc.emit('exit', 0);
      await messagePromise;
    });

    it('should emit output events for stderr', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const outputSpy = vi.fn();
      replChat.on('output', outputSpy);

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();

      mockProc.stderr.emit('data', Buffer.from('error message\n'));

      expect(outputSpy).toHaveBeenCalledWith({
        chunk: 'error message\n',
        stream: 'stderr',
      });

      // Clean up
      mockProc.emit('exit', 0);
      await messagePromise;
    });

    it('should handle successful exit and add output to history', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();

      mockProc.stdout.emit('data', Buffer.from('response text'));
      mockProc.emit('exit', 0);

      await messagePromise;

      expect(replChat.activeProcess).toBeNull();

      const assistantEntry = replChat.history.find(e => e.role === 'assistant');
      expect(assistantEntry).toBeDefined();
      expect(assistantEntry.content).toBe('response text');
    });

    it('should handle SIGTERM exit without error', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();

      mockProc.emit('exit', null, 'SIGTERM');

      await messagePromise;

      expect(replChat.activeProcess).toBeNull();
      // Should not add assistant entry on cancel
      const assistantEntry = replChat.history.find(e => e.role === 'assistant');
      expect(assistantEntry).toBeUndefined();
    });

    it('should handle non-zero exit code as error', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      // Add error listener to prevent EventEmitter throw on emit('error')
      replChat.on('error', () => {});

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();

      mockProc.emit('exit', 1);

      await messagePromise;

      expect(outputCapture.some(line => line.includes('[Error: Process exited with code 1]'))).toBe(true);
    });

    it('should process next queued message on completion', async () => {
      const mockProc1 = new EventEmitter();
      mockProc1.stdout = new EventEmitter();
      mockProc1.stderr = new EventEmitter();
      mockProc1.pid = 1234;

      const mockProc2 = new EventEmitter();
      mockProc2.stdout = new EventEmitter();
      mockProc2.stderr = new EventEmitter();
      mockProc2.pid = 5678;

      mockSpawn
        .mockReturnValueOnce(mockProc1)
        .mockReturnValueOnce(mockProc2);

      const msg1Promise = replChat.sendMessage('msg1');
      await Promise.resolve();
      await replChat.sendMessage('msg2');

      expect(replChat.queueSize).toBe(1);

      // When mockProc1 exits, _processMessage recursively processes msg2
      // msg1Promise won't resolve until msg2 also completes
      const nextStarted = new Promise(resolve => replChat.once('processing:start', resolve));
      mockProc1.emit('exit', 0);
      await nextStarted;

      expect(mockSpawn).toHaveBeenCalledTimes(2);
      expect(mockSpawn).toHaveBeenLastCalledWith(
        'claude',
        ['-p', 'msg2'],
        expect.any(Object)
      );
      expect(replChat.queueSize).toBe(0);

      // Exit mockProc2 so msg1Promise can resolve
      mockProc2.emit('exit', 0);
      await msg1Promise;
    });

    it('should prompt readline when queue is empty after completion', async () => {
      const rl = new EventEmitter();
      rl.setPrompt = vi.fn();
      rl.prompt = vi.fn();
      rl.close = vi.fn();

      replChat.readline = rl;

      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();
      rl.prompt.mockClear();

      mockProc.emit('exit', 0);
      await messagePromise;

      expect(rl.prompt).toHaveBeenCalledTimes(1);
    });

    it('should handle process spawn error', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const errorSpy = vi.fn();
      replChat.on('error', errorSpy);

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();
      outputCapture = [];

      mockProc.emit('error', new Error('spawn failed'));

      await messagePromise;

      expect(replChat.activeProcess).toBeNull();
      expect(errorSpy).toHaveBeenCalledWith(expect.objectContaining({
        message: 'spawn failed',
      }));
      expect(outputCapture.some(line => line.includes('[Error: spawn failed]'))).toBe(true);
    });

    it('should respect maxHistory limit', async () => {
      const chat = new REPLChat({
        maxHistory: 3,
        outputHandler: (text) => outputCapture.push(text),
      });
      await chat.start();

      // Send 3 messages
      for (let i = 1; i <= 3; i++) {
        const mockProc = new EventEmitter();
        mockProc.stdout = new EventEmitter();
        mockProc.stderr = new EventEmitter();
        mockProc.pid = 1234 + i;
        mockSpawn.mockReturnValueOnce(mockProc);
        const messagePromise = chat.sendMessage(`msg ${i}`);
        await Promise.resolve();
        mockProc.stdout.emit('data', Buffer.from(`response ${i}`));
        mockProc.emit('exit', 0);
        await messagePromise;
        await Promise.resolve();
      }

      // History should contain 3 entries (trimmed to maxHistory)
      expect(chat.history.length).toBeLessThanOrEqual(3);
      expect(chat.getHistory()).toEqual([
        { role: 'assistant', content: 'response 2', timestamp: expect.any(String) },
        { role: 'user', content: 'msg 3', timestamp: expect.any(String) },
        { role: 'assistant', content: 'response 3', timestamp: expect.any(String) },
      ]);
      chat.stop();
    });
  });

});
