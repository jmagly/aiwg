import { vi } from 'vitest';
import { EventEmitter } from 'node:events';

export const createMockProcess = () => {
  const proc = new EventEmitter();
  proc.pid = Math.floor(Math.random() * 10000);
  proc.kill = vi.fn();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  return proc;
};

let mockTaskCounter = 0;
export const createMockTaskStore = () => {
  mockTaskCounter = 0;
  return {
    createTask: vi.fn((opts) => ({
      id: `task-${String(mockTaskCounter++).padStart(4, '0')}`,
      ...opts,
      state: 'queued',
      createdAt: new Date().toISOString(),
    })),
    startTask: vi.fn(),
    completeTask: vi.fn(),
    failTask: vi.fn(),
    cancelTask: vi.fn(),
    appendOutput: vi.fn(),
    getTask: vi.fn((id) => ({ id, state: 'running' })),
  };
};

