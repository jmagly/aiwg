import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { REPLChat } from '../../../tools/daemon/repl-chat.mjs';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    pid: 1234,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(() => true),
  });
}

describe('REPLChat stop with pending input (#4860)', () => {
  let cwd;
  let chat;
  let children;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'aiwg-repl-stop-'));
    chat = new REPLChat({ cwd, outputHandler: vi.fn() });
    children = [];
    spawn.mockImplementation(() => {
      const child = fakeChild();
      children.push(child);
      return child;
    });
  });

  afterEach(() => {
    chat.stop();
    for (const child of children) child.emit('exit', null, 'SIGTERM');
    rmSync(cwd, { recursive: true, force: true });
  });

  it.each([
    { label: 'SIGTERM', code: null, signal: 'SIGTERM' },
    { label: 'normal exit racing with stop', code: 0, signal: null },
  ])('does not spawn queued input after $label', async ({ code, signal }) => {
    await chat.start();
    const processing = chat.sendMessage('first');
    await chat.sendMessage('queued');
    expect(chat.queueSize).toBe(1);

    chat.stop();
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM');
    children[0].emit('exit', code, signal);
    // Let the completion continuation reach the queue without waiting for any
    // accidentally spawned child to finish (the regression must fail promptly).
    await Promise.resolve();

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(chat.queueSize).toBe(0);
    await processing;
    expect(chat.running).toBe(false);
    expect(chat.isProcessing).toBe(false);
    expect(chat.getHistory().filter(entry => entry.role === 'user').map(entry => entry.content))
      .toEqual(['first']);
  });

  it('drops pending input before a subsequent start', async () => {
    await chat.start();
    const processing = chat.sendMessage('first');
    await chat.sendMessage('queued');
    chat.stop();
    // Restart before the terminated child delivers its asynchronous exit.
    await chat.start();
    children[0].emit('exit', null, 'SIGTERM');
    await Promise.resolve();

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(chat.queueSize).toBe(0);
    await processing;
    const fresh = chat.sendMessage('fresh');
    expect(spawn).toHaveBeenLastCalledWith('claude', ['-p', 'fresh'], expect.objectContaining({ cwd }));
    children[1].emit('exit', 0);
    await fresh;
  });
});
