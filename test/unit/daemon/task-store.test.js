/**
 * Unit tests for TaskStore
 * @source @tools/daemon/task-store.mjs
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TaskStore } from '../../../tools/daemon/task-store.mjs';
import { createTaskStoreFixture } from '../../helpers/daemon/task-store.mjs';

// Mock modules
vi.mock('node:fs');
vi.mock('node:path');

describe('TaskStore', () => {
  let store, mockFs;

  beforeEach(async () => {
    ({ store, mockFs } = await createTaskStoreFixture());
  });

  describe('constructor', () => {
    it('sets storePath from parameter', () => {
      expect(store.storePath).toBe('/tmp/tasks.json');
    });

    it('initializes empty tasks map', () => {
      expect(store.tasks.size).toBe(0);
    });

    it('initializes taskIdCounter to 0', () => {
      expect(store.taskIdCounter).toBe(0);
    });
  });

  describe('initialize', () => {
    it('creates parent directory if needed', async () => {
      mockFs.existsSync = vi.fn(() => false);
      await store.initialize();
      expect(mockFs.mkdirSync).toHaveBeenCalledWith('/tmp', { recursive: true });
    });

    it('loads existing tasks from disk', async () => {
      const existingData = {
        tasks: [
          { id: 'task-0000', prompt: 'test1', state: 'completed' },
          { id: 'task-0001', prompt: 'test2', state: 'running' },
        ],
      };
      mockFs.existsSync = vi.fn(() => true);
      mockFs.readFileSync = vi.fn(() => JSON.stringify(existingData));

      await store.initialize();

      expect(store.tasks.size).toBe(2);
      expect(store.tasks.get('task-0000')).toEqual(existingData.tasks[0]);
      expect(store.tasks.get('task-0001')).toEqual(existingData.tasks[1]);
    });

    it('tracks highest ID for counter', async () => {
      const existingData = {
        tasks: [
          { id: 'task-0000', prompt: 'test1' },
          { id: 'task-0005', prompt: 'test2' },
          { id: 'task-0003', prompt: 'test3' },
        ],
      };
      mockFs.existsSync = vi.fn(() => true);
      mockFs.readFileSync = vi.fn(() => JSON.stringify(existingData));

      await store.initialize();

      // Counter should be highest + 1
      expect(store.taskIdCounter).toBe(6);
    });

    it('fails closed on corrupted JSON and preserves the source', async () => {
      mockFs.existsSync = vi.fn(() => true);
      mockFs.readFileSync = vi.fn(() => 'not valid json{');

      await expect(store.initialize()).rejects.toThrow('recovery required');

      expect(store.tasks.size).toBe(0);
      expect(store.taskIdCounter).toBe(0);
      expect(mockFs.writeFileSync).not.toHaveBeenCalled();
      expect(mockFs.renameSync).not.toHaveBeenCalled();
      expect(mockFs.unlinkSync).not.toHaveBeenCalled();
    });

    it('handles missing tasks array', async () => {
      mockFs.existsSync = vi.fn(() => true);
      mockFs.readFileSync = vi.fn(() => JSON.stringify({ version: 1 }));

      await store.initialize();

      expect(store.tasks.size).toBe(0);
    });
  });

  describe('createTask', () => {
    it('returns task with auto-incrementing id', () => {
      const task1 = store.createTask({ prompt: 'test1' });
      const task2 = store.createTask({ prompt: 'test2' });

      expect(task1.id).toBe('task-0000');
      expect(task2.id).toBe('task-0001');
    });

    it('uses task-NNNN format with zero padding', () => {
      for (let i = 0; i < 3; i++) {
        store.createTask({ prompt: 'test' });
      }

      const task = store.createTask({ prompt: 'test' });
      expect(task.id).toBe('task-0003');
    });

    it('sets default values', () => {
      const task = store.createTask({ prompt: 'test prompt' });

      expect(task.state).toBe('queued');
      expect(task.prompt).toBe('test prompt');
      expect(task.agent).toBeNull();
      expect(task.priority).toBe(0);
      expect(task.startedAt).toBeNull();
      expect(task.completedAt).toBeNull();
      expect(task.pid).toBeNull();
      expect(task.result).toBeNull();
      expect(task.error).toBeNull();
      expect(task.output).toBe('');
      expect(task.createdAt).toBeDefined();
    });

    it('accepts agent option', () => {
      const task = store.createTask({ prompt: 'test', agent: 'test-engineer' });
      expect(task.agent).toBe('test-engineer');
    });

    it('accepts priority option', () => {
      const task = store.createTask({ prompt: 'test', priority: 10 });
      expect(task.priority).toBe(10);
    });

    it('accepts metadata option', () => {
      const metadata = { source: 'cli', user: 'test' };
      const task = store.createTask({ prompt: 'test', metadata });
      expect(task.metadata).toEqual(metadata);
    });

    it('persists to disk', () => {
      store.createTask({ prompt: 'test' });
      expect(mockFs.writeFileSync).toHaveBeenCalledWith(
        expect.stringMatching(/^\/tmp\/tasks\.json\..*\.tmp$/),
        expect.stringContaining('task-0000'),
        expect.objectContaining({ flag: 'wx' })
      );
    });
  });

  describe('updateTask', () => {
    beforeEach(() => {
      store.createTask({ prompt: 'test' });
    });

    it('throws for unknown task', () => {
      expect(() => store.updateTask('task-9999', {})).toThrow('Task not found: task-9999');
    });

    it('validates state values', () => {
      expect(() => store.updateTask('task-0000', { state: 'invalid' })).toThrow('Invalid state: invalid');
    });

    it('updates task properties', () => {
      const task = store.updateTask('task-0000', {
        state: 'running',
        pid: 1234,
      });

      expect(task.state).toBe('running');
      expect(task.pid).toBe(1234);
    });

    it('persists changes', () => {
      const writeCallsBefore = mockFs.writeFileSync.mock.calls.length;
      store.updateTask('task-0000', { state: 'running' });
      expect(mockFs.writeFileSync.mock.calls.length).toBeGreaterThan(writeCallsBefore);
    });

    it('returns updated task', () => {
      const task = store.updateTask('task-0000', { state: 'completed' });
      expect(task).toBe(store.tasks.get('task-0000'));
    });
  });

  describe('startTask', () => {
    beforeEach(() => {
      store.createTask({ prompt: 'test' });
    });

    it('sets state to running', () => {
      const task = store.startTask('task-0000', 1234);
      expect(task.state).toBe('running');
    });

    it('sets startedAt timestamp', () => {
      const task = store.startTask('task-0000', 1234);
      expect(task.startedAt).toBeDefined();
      expect(new Date(task.startedAt).getTime()).toBeGreaterThan(0);
    });

    it('sets pid', () => {
      const task = store.startTask('task-0000', 5678);
      expect(task.pid).toBe(5678);
    });
  });

  describe('completeTask', () => {
    beforeEach(() => {
      const task = store.createTask({ prompt: 'test' });
      store.startTask(task.id, 1234);
    });

    it('sets state to completed', () => {
      const task = store.completeTask('task-0000', 'result data');
      expect(task.state).toBe('completed');
    });

    it('sets completedAt timestamp', () => {
      const task = store.completeTask('task-0000', 'result');
      expect(task.completedAt).toBeDefined();
      expect(new Date(task.completedAt).getTime()).toBeGreaterThan(0);
    });

    it('sets result', () => {
      const task = store.completeTask('task-0000', 'success output');
      expect(task.result).toBe('success output');
    });

    it('clears pid', () => {
      const task = store.completeTask('task-0000', 'result');
      expect(task.pid).toBeNull();
    });
  });

  describe('failTask', () => {
    beforeEach(() => {
      const task = store.createTask({ prompt: 'test' });
      store.startTask(task.id, 1234);
    });

    it('sets state to failed', () => {
      const task = store.failTask('task-0000', 'error message');
      expect(task.state).toBe('failed');
    });

    it('sets completedAt timestamp', () => {
      const task = store.failTask('task-0000', 'error');
      expect(task.completedAt).toBeDefined();
      expect(new Date(task.completedAt).getTime()).toBeGreaterThan(0);
    });

    it('sets error from string', () => {
      const task = store.failTask('task-0000', 'test error');
      expect(task.error).toBe('test error');
    });

    it('handles Error objects', () => {
      const error = new Error('Something went wrong');
      const task = store.failTask('task-0000', error);
      expect(task.error).toBe('Something went wrong');
    });

    it('clears pid', () => {
      const task = store.failTask('task-0000', 'error');
      expect(task.pid).toBeNull();
    });
  });

  describe('cancelTask', () => {
    beforeEach(() => {
      const task = store.createTask({ prompt: 'test' });
      store.startTask(task.id, 1234);
    });

    it('sets state to cancelled', () => {
      const task = store.cancelTask('task-0000');
      expect(task.state).toBe('cancelled');
    });

    it('sets completedAt timestamp', () => {
      const task = store.cancelTask('task-0000');
      expect(task.completedAt).toBeDefined();
      expect(new Date(task.completedAt).getTime()).toBeGreaterThan(0);
    });

    it('clears pid', () => {
      const task = store.cancelTask('task-0000');
      expect(task.pid).toBeNull();
    });
  });

  describe('appendOutput', () => {
    beforeEach(() => {
      store.createTask({ prompt: 'test' });
    });

    it('appends to task output', () => {
      store.appendOutput('task-0000', 'line 1\n');
      store.appendOutput('task-0000', 'line 2\n');

      const task = store.getTask('task-0000');
      expect(task.output).toBe('line 1\nline 2\n');
    });

    it('does not persist on every chunk', () => {
      const writeCallsBefore = mockFs.writeFileSync.mock.calls.length;
      store.appendOutput('task-0000', 'chunk');
      expect(mockFs.writeFileSync.mock.calls.length).toBe(writeCallsBefore);
    });

    it('handles unknown task gracefully', () => {
      expect(() => store.appendOutput('task-9999', 'data')).not.toThrow();
    });
  });

  describe('getTask', () => {
    beforeEach(() => {
      store.createTask({ prompt: 'test' });
    });

    it('returns task by id', () => {
      const task = store.getTask('task-0000');
      expect(task).toBeDefined();
      expect(task.id).toBe('task-0000');
    });

    it('returns null for unknown task', () => {
      expect(store.getTask('task-9999')).toBeNull();
    });
  });

  describe('size getter', () => {
    it('returns task count', () => {
      expect(store.size).toBe(0);

      store.createTask({ prompt: 'test1' });
      expect(store.size).toBe(1);

      store.createTask({ prompt: 'test2' });
      expect(store.size).toBe(2);
    });
  });

  describe('_persist', () => {
    beforeEach(() => {
      store.createTask({ prompt: 'test' });
    });

    it('writes tasks to disk in JSON format', async () => {
      // Clear previous calls
      mockFs.writeFileSync.mockClear();

      store._persist();

      const writes = mockFs.writeFileSync.mock.calls.filter(([file]) => typeof file === 'string' && file.endsWith('.tmp'));
      expect(writes).toHaveLength(1);
      const [path, data] = writes[0];
      expect(path).toMatch(/^\/tmp\/tasks\.json\..*\.tmp$/);
      expect(mockFs.renameSync).toHaveBeenCalledWith(path, '/tmp/tasks.json');

      const parsed = JSON.parse(data);
      expect(parsed.version).toBe(2);
      expect(parsed.tasks).toHaveLength(1);
      expect(parsed.tasks).toEqual([store.getTask('task-0000')]);
      expect(parsed.tasks[0]).toMatchObject({ id: 'task-0000', prompt: 'test', state: 'queued' });
      const reloaded = new TaskStore(store.storePath);
      await reloaded.initialize();
      expect(reloaded.getTask('task-0000')).toEqual(store.getTask('task-0000'));
      expect(reloaded.taskIdCounter).toBe(1);
      expect(parsed.updatedAt).toBeDefined();
    });

    it('propagates write errors to prevent unpersisted execution', () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockFs.writeFileSync = vi.fn(() => {
        throw new Error('Disk full');
      });

      expect(() => store._persist()).toThrow('Disk full');

      consoleError.mockRestore();
    });
  });
});
