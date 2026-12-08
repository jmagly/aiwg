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

  describe('constructor', () => {
    it('should use default options', () => {
      const chat = new REPLChat();

      expect(chat.agentCommand).toBe('claude');
      expect(chat.agentArgs).toEqual([]);
      expect(chat.cwd).toBe(process.cwd());
      expect(chat.activeProcess).toBeNull();
      expect(chat.running).toBe(false);
      expect(chat.inputQueue).toEqual([]);
      expect(chat.history).toEqual([]);
      expect(chat.maxHistory).toBe(100);
      expect(chat.readline).toBeNull();
      expect(chat.outputHandler).toBeNull();
      expect(chat.promptString).toBe('aiwg> ');
      expect(chat.supervisor).toBeNull();
    });

    it('should use custom options', () => {
      const outputHandler = vi.fn();
      const supervisor = { getStatus: vi.fn() };
      const chat = new REPLChat({
        agentCommand: 'custom-agent',
        agentArgs: ['--arg1', '--arg2'],
        cwd: '/custom/dir',
        maxHistory: 50,
        outputHandler,
        prompt: 'custom> ',
        supervisor,
      });

      expect(chat.agentCommand).toBe('custom-agent');
      expect(chat.agentArgs).toEqual(['--arg1', '--arg2']);
      expect(chat.cwd).toBe('/custom/dir');
      expect(chat.maxHistory).toBe(50);
      expect(chat.outputHandler).toBe(outputHandler);
      expect(chat.promptString).toBe('custom> ');
      expect(chat.supervisor).toBe(supervisor);
    });
  });

  describe('start', () => {
    it('should set running to true and emit started', async () => {
      const startedSpy = vi.fn();
      replChat.on('started', startedSpy);

      await replChat.start();

      expect(replChat.running).toBe(true);
      expect(startedSpy).toHaveBeenCalledTimes(1);
    });

    it('should setup readline interface when provided', async () => {
      const rl = new EventEmitter();
      rl.setPrompt = vi.fn();
      rl.prompt = vi.fn();
      rl.close = vi.fn();

      await replChat.start(rl);

      expect(replChat.readline).toBe(rl);
      expect(rl.setPrompt).toHaveBeenCalledWith('aiwg> ');
      expect(rl.prompt).toHaveBeenCalledTimes(1);
    });

    it('should handle readline line events', async () => {
      const rl = new EventEmitter();
      rl.setPrompt = vi.fn();
      rl.prompt = vi.fn();
      rl.close = vi.fn();

      // Mock spawn for message processing
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      await replChat.start(rl);

      // Emit line event - this will trigger sendMessage which is async
      const linePromise = new Promise((resolve) => {
        replChat.on('message:sent', resolve);
      });
      rl.emit('line', 'test message');
      await linePromise;

      expect(mockSpawn).toHaveBeenCalledWith('claude', ['-p', 'test message'], expect.any(Object));
    });

    it('should prompt again on empty line', async () => {
      const rl = new EventEmitter();
      rl.setPrompt = vi.fn();
      rl.prompt = vi.fn();
      rl.close = vi.fn();

      await replChat.start(rl);
      rl.prompt.mockClear();

      rl.emit('line', '   ');

      expect(rl.prompt).toHaveBeenCalledTimes(1);
      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('should handle readline close event', async () => {
      const rl = new EventEmitter();
      rl.setPrompt = vi.fn();
      rl.prompt = vi.fn();
      rl.close = vi.fn();

      await replChat.start(rl);

      rl.emit('close');

      expect(replChat.running).toBe(false);
    });

    it('should be no-op when already running', async () => {
      const startedSpy = vi.fn();
      replChat.on('started', startedSpy);

      await replChat.start();
      await replChat.start();

      expect(startedSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('stop', () => {
    it('should set running to false and emit stopped', async () => {
      const stoppedSpy = vi.fn();
      replChat.on('stopped', stoppedSpy);

      await replChat.start();
      replChat.stop();

      expect(replChat.running).toBe(false);
      expect(stoppedSpy).toHaveBeenCalledTimes(1);
    });

    it('should kill active process', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockProc.kill = vi.fn();
      mockSpawn.mockReturnValue(mockProc);

      await replChat.start();
      const messagePromise = replChat.sendMessage('test');
      // Wait a tick for process to be assigned
      await Promise.resolve();

      replChat.stop();

      expect(mockProc.kill).toHaveBeenCalledWith('SIGTERM');
      expect(replChat.activeProcess).toBeNull();

      // Resolve the hanging promise
      mockProc.emit('exit', null, 'SIGTERM');
      await messagePromise.catch(() => {});
    });

    it('should handle process kill error gracefully', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockProc.kill = vi.fn(() => {
        throw new Error('Process not found');
      });
      mockSpawn.mockReturnValue(mockProc);

      await replChat.start();
      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();

      expect(() => replChat.stop()).not.toThrow();
      expect(replChat.activeProcess).toBeNull();

      mockProc.emit('exit', null, 'SIGTERM');
      await messagePromise.catch(() => {});
    });

    it('should close readline interface', async () => {
      const rl = new EventEmitter();
      rl.setPrompt = vi.fn();
      rl.prompt = vi.fn();
      rl.close = vi.fn();

      await replChat.start(rl);
      replChat.stop();

      expect(rl.close).toHaveBeenCalledTimes(1);
      expect(replChat.readline).toBeNull();
    });

    it('should be no-op when not running', () => {
      const stoppedSpy = vi.fn();
      replChat.on('stopped', stoppedSpy);

      replChat.stop();

      expect(stoppedSpy).not.toHaveBeenCalled();
    });
  });

  describe('sendMessage', () => {
    beforeEach(async () => {
      await replChat.start();
    });

    it('should throw when not running', async () => {
      replChat.stop();

      await expect(replChat.sendMessage('test')).rejects.toThrow('REPL is not running');
    });

    it('should add user message to history', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const messagePromise = replChat.sendMessage('test message');

      // Wait for history to be added
      await Promise.resolve();

      expect(replChat.history).toHaveLength(1);
      expect(replChat.history[0].role).toBe('user');
      expect(replChat.history[0].content).toBe('test message');
      expect(replChat.history[0].timestamp).toBeDefined();

      // Clean up
      mockProc.emit('exit', 0);
      await messagePromise;
    });

    it('should queue message when agent is processing', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const queuedSpy = vi.fn();
      replChat.on('queued', queuedSpy);

      const msg1Promise = replChat.sendMessage('msg1');
      await Promise.resolve(); // Wait for first message to start processing

      await replChat.sendMessage('msg2'); // This should be queued

      expect(replChat.inputQueue).toEqual(['msg2']);
      expect(queuedSpy).toHaveBeenCalledWith({
        message: 'msg2',
        queueSize: 1,
      });

      // Clean up - clear queue to prevent recursive _processMessage hang
      replChat.inputQueue = [];
      mockProc.emit('exit', 0);
      await msg1Promise;
    });

    it('should process message immediately when idle', async () => {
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
        })
      );

      // Clean up
      mockProc.emit('exit', 0);
      await messagePromise;
    });
  });

  describe('getHistory', () => {
    beforeEach(async () => {
      await replChat.start();
      // Add some history entries
      for (let i = 1; i <= 5; i++) {
        replChat.history.push({
          role: 'user',
          content: `message ${i}`,
          timestamp: new Date().toISOString(),
        });
      }
    });

    it('should return all history entries', () => {
      const history = replChat.getHistory();

      expect(history).toHaveLength(5);
      expect(history[0].content).toBe('message 1');
      expect(history[4].content).toBe('message 5');
    });

    it('should return a copy of history', () => {
      const history = replChat.getHistory();

      history.push({ role: 'user', content: 'extra', timestamp: new Date().toISOString() });

      expect(replChat.history).toHaveLength(5);
    });
  });

  describe('isProcessing getter', () => {
    beforeEach(async () => {
      await replChat.start();
    });

    it('should return false when no active process', () => {
      expect(replChat.isProcessing).toBe(false);
    });

    it('should return true when process is active', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      const messagePromise = replChat.sendMessage('test');
      await Promise.resolve();

      expect(replChat.isProcessing).toBe(true);

      // Clean up
      mockProc.emit('exit', 0);
      await messagePromise;
    });
  });

  describe('queueSize getter', () => {
    beforeEach(async () => {
      await replChat.start();
    });

    it('should return queue length', async () => {
      const mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.pid = 1234;
      mockSpawn.mockReturnValue(mockProc);

      expect(replChat.queueSize).toBe(0);

      const msg1Promise = replChat.sendMessage('msg1');
      await Promise.resolve();
      await replChat.sendMessage('msg2');
      await replChat.sendMessage('msg3');

      expect(replChat.queueSize).toBe(2);

      // Clean up - clear queue to prevent recursive _processMessage hang
      replChat.inputQueue = [];
      mockProc.emit('exit', 0);
      await msg1Promise;
    });
  });

  describe('_write', () => {
    it('should use outputHandler when provided', () => {
      const outputHandler = vi.fn();
      const chat = new REPLChat({ outputHandler });

      chat._write('test output');

      expect(outputHandler).toHaveBeenCalledWith('test output');
    });

    it('should use process.stdout when no outputHandler', () => {
      const chat = new REPLChat();
      const stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      chat._write('test output');

      expect(stdoutWrite).toHaveBeenCalledWith('test output');

      stdoutWrite.mockRestore();
    });
  });
});
