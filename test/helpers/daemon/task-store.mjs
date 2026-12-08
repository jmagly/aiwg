import { vi } from 'vitest';
import { TaskStore } from '../../../tools/daemon/task-store.mjs';

// Callers hoist vi.mock for fs/path; each case receives a new private file map.
export async function createTaskStoreFixture() {
  vi.clearAllMocks();
  const mockFs = (await import('node:fs')).default;
  const mockPath = (await import('node:path')).default;
  const files = new Map();
  mockFs.existsSync = vi.fn(file => files.has(file));
  mockFs.mkdirSync = vi.fn();
  mockFs.readFileSync = vi.fn(file => files.get(file) || '{}');
  mockFs.writeFileSync = vi.fn((file, content) => {
    if (typeof file === 'string') files.set(file, content);
  });
  mockFs.renameSync = vi.fn((source, target) => {
    files.set(target, files.get(source));
    files.delete(source);
  });
  mockFs.unlinkSync = vi.fn(file => files.delete(file));
  mockPath.dirname = vi.fn(p => p.replace(/\/[^/]*$/, ''));
  return { store: new TaskStore('/tmp/tasks.json'), mockFs };
}
