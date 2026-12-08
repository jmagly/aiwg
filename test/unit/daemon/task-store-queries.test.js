/** TaskStore queries and retention; the store and persistence logic remain real. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTaskStoreFixture } from '../../helpers/daemon/task-store.mjs';

vi.mock('node:fs');
vi.mock('node:path');

describe('TaskStore', () => {
  let store, mockFs;

  beforeEach(async () => {
    ({ store, mockFs } = await createTaskStoreFixture());
  });

  describe('getTasks', () => {
    beforeEach(() => {
      store.createTask({ prompt: 'test1', agent: 'agent-a' });
      store.tasks.get('task-0000').createdAt = '2026-01-01T00:00:01Z';
      store.startTask('task-0000', 1234);

      store.createTask({ prompt: 'test2', agent: 'agent-b' });
      store.tasks.get('task-0001').createdAt = '2026-01-01T00:00:02Z';
      store.completeTask('task-0001', 'result');

      store.createTask({ prompt: 'test3', agent: 'agent-a' });
      store.tasks.get('task-0002').createdAt = '2026-01-01T00:00:03Z';
    });

    it('returns all tasks', () => {
      const tasks = store.getTasks();
      expect(tasks).toHaveLength(3);
    });

    it('sorts by creation time, newest first', () => {
      const tasks = store.getTasks();
      expect(tasks[0].id).toBe('task-0002');
      expect(tasks[1].id).toBe('task-0001');
      expect(tasks[2].id).toBe('task-0000');
    });

    it('filters by state', () => {
      const running = store.getTasks({ state: 'running' });
      expect(running).toHaveLength(1);
      expect(running[0].state).toBe('running');

      const completed = store.getTasks({ state: 'completed' });
      expect(completed).toHaveLength(1);
      expect(completed[0].state).toBe('completed');

      const queued = store.getTasks({ state: 'queued' });
      expect(queued).toHaveLength(1);
      expect(queued[0].state).toBe('queued');
    });

    it('filters by agent', () => {
      const agentA = store.getTasks({ agent: 'agent-a' });
      expect(agentA).toHaveLength(2);

      for (const task of agentA) {
        expect(task.agent).toBe('agent-a');
      }
    });

    it('applies limit', () => {
      const tasks = store.getTasks({ limit: 2 });
      expect(tasks).toHaveLength(2);
      expect(tasks[0].id).toBe('task-0002');
      expect(tasks[1].id).toBe('task-0001');
    });

    it('combines filters', () => {
      const tasks = store.getTasks({ agent: 'agent-a', state: 'running', limit: 5 });
      expect(tasks).toHaveLength(1);
      expect(tasks[0].id).toBe('task-0000');
    });
  });

  describe('getStats', () => {
    beforeEach(() => {
      store.createTask({ prompt: 'test1' });
      store.createTask({ prompt: 'test2' });
      store.createTask({ prompt: 'test3' });
      store.createTask({ prompt: 'test4' });

      store.startTask('task-0000', 1234);
      store.completeTask('task-0001', 'result');
      store.failTask('task-0002', 'error');
      // task-0003 remains queued
    });

    it('returns counts by state', () => {
      const stats = store.getStats();

      expect(stats.total).toBe(4);
      expect(stats.queued).toBe(1);
      expect(stats.running).toBe(1);
      expect(stats.completed).toBe(1);
      expect(stats.failed).toBe(1);
      expect(stats.cancelled).toBe(0);
    });
  });

  describe('getSummary', () => {
    beforeEach(() => {
      store.createTask({ prompt: 'test1', agent: 'agent-a' });
      store.startTask('task-0000', 1234);

      store.createTask({ prompt: 'test2' });
      store.completeTask('task-0001', 'result');

      store.createTask({ prompt: 'test3' });
    });

    it('includes stats', () => {
      const summary = store.getSummary();
      expect(summary.stats).toBeDefined();
      expect(summary.stats.total).toBe(3);
    });

    it('includes running tasks', () => {
      const summary = store.getSummary();
      expect(summary.running).toHaveLength(1);
      expect(summary.running[0].id).toBe('task-0000');
      expect(summary.running[0].agent).toBe('agent-a');
      expect(summary.running[0].startedAt).toBeDefined();
    });

    it('truncates prompts to 80 chars', () => {
      const longPrompt = 'a'.repeat(200);
      store.createTask({ prompt: longPrompt });

      const summary = store.getSummary();
      const recentTask = summary.recent.find(t => t.id === 'task-0003');
      expect(recentTask.prompt).toHaveLength(80);
    });

    it('includes recent tasks (limit 5)', () => {
      // Create 7 more tasks
      for (let i = 0; i < 7; i++) {
        store.createTask({ prompt: `test-${i}` });
      }

      const summary = store.getSummary();
      expect(summary.recent).toHaveLength(5);
    });

    it('includes task state and completedAt in recent', () => {
      const summary = store.getSummary();
      const completedTask = summary.recent.find(t => t.id === 'task-0001');
      expect(completedTask.state).toBe('completed');
      expect(completedTask.completedAt).toBeDefined();
    });
  });

  describe('cleanup', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      // Create tasks at different times
      store.createTask({ prompt: 'old1' });
      store.completeTask('task-0000', 'result');
      store.tasks.get('task-0000').completedAt = new Date('2025-12-01T00:00:00Z').toISOString();

      store.createTask({ prompt: 'old2' });
      store.failTask('task-0001', 'error');
      store.tasks.get('task-0001').completedAt = new Date('2025-12-15T00:00:00Z').toISOString();

      store.createTask({ prompt: 'recent' });
      store.completeTask('task-0002', 'result');
      store.tasks.get('task-0002').completedAt = new Date('2025-12-28T00:00:00Z').toISOString();

      store.createTask({ prompt: 'running' });
      store.startTask('task-0003', 1234);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('removes old completed tasks', () => {
      const removed = store.cleanup(7 * 24 * 60 * 60 * 1000); // 7 days
      expect(removed).toBe(2);
      expect(store.tasks.has('task-0000')).toBe(false);
      expect(store.tasks.has('task-0001')).toBe(false);
    });

    it('preserves recent tasks', () => {
      store.cleanup(7 * 24 * 60 * 60 * 1000);
      expect(store.tasks.has('task-0002')).toBe(true);
    });

    it('preserves running tasks', () => {
      store.cleanup(7 * 24 * 60 * 60 * 1000);
      expect(store.tasks.has('task-0003')).toBe(true);
    });

    it('respects maxAge parameter', () => {
      const removed = store.cleanup(20 * 24 * 60 * 60 * 1000); // 20 days
      expect(removed).toBe(1); // Only task-0000 is older than 20 days
    });

    it('persists after removal', () => {
      const writeCallsBefore = mockFs.writeFileSync.mock.calls.length;
      store.cleanup(7 * 24 * 60 * 60 * 1000);
      expect(mockFs.writeFileSync.mock.calls.length).toBeGreaterThan(writeCallsBefore);
    });

    it('returns 0 when nothing to clean', () => {
      const removed = store.cleanup(365 * 24 * 60 * 60 * 1000); // 365 days
      expect(removed).toBe(0);
    });

    it('removes cancelled tasks', () => {
      store.cancelTask('task-0003');
      store.tasks.get('task-0003').completedAt = new Date('2025-12-01T00:00:00Z').toISOString();

      const removed = store.cleanup(7 * 24 * 60 * 60 * 1000);
      expect(removed).toBe(3);
      expect(store.tasks.has('task-0003')).toBe(false);
    });
  });

});
