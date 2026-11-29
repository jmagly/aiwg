// Forces stale-owner recovery to race with publication of a live successor.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs, { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readlinkSync, rmSync, unlinkSync } from 'node:fs';
import { runLineMemory } from '../../../agentic/code/addons/line-memory/commands/line-memory.mjs';
import { runLineMemory as runPlugin } from '../../../agentic/code/plugins/line-memory/commands/line-memory.mjs';
import { acquireMemoryLock } from '../../../agentic/code/addons/line-memory/commands/project-lock.mjs';

let projectDir: string;
beforeEach(async () => {
  projectDir = await mkdtemp(path.join(tmpdir(), 'aiwg-line-memory-lock-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(projectDir, { recursive: true, force: true });
});

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it.each([['addon', runLineMemory], ['plugin', runPlugin]] as const)(
  '%s cannot delete a successor lock using a stale dead-owner observation', async (_site, run) => {
    const lockPath = path.join(projectDir, '.aiwg/memory/line-memory.lock');
    const memoryPath = path.join(projectDir, '.aiwg/memory/line-memory.txt');
    await mkdir(path.dirname(lockPath), { recursive: true });
    const deadPid = 2_000_000_000;
    await writeFile(lockPath, JSON.stringify({ pid: deadPid }));
    const kill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation((pid, ...args) => {
      if (pid === deadPid) throw Object.assign(new Error('owner exited'), { code: 'ESRCH' });
      return kill(pid, ...args);
    });
    const observed = signal();
    const resume = signal();
    const checkedSuccessor = signal();
    const read = fs.readFile.bind(fs);
    let delayed = false;
    vi.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
      const value = await read(...args);
      if (args[0] === lockPath) {
        if (!delayed) {
          delayed = true;
          observed.resolve();
          await resume.promise;
        } else checkedSuccessor.resolve();
      }
      return value;
    });
    let finished = false;
    const pending = run('add', ['must wait for successor'], projectDir).then(outcome => {
      finished = true;
      return outcome;
    });
    try {
      await observed.promise;
      // The old owner releases/exits and another writer acquires before the
      // suspended waiter's liveness check. No sleeps or scheduler luck involved.
      await rm(lockPath);
      const successor = JSON.stringify({ pid: process.pid });
      await writeFile(lockPath, successor);
      resume.resolve();
      await Promise.race([checkedSuccessor.promise, pending]);
      expect(finished, 'a waiter succeeded while the successor still owned the lock').toBe(false);
      expect(await read(lockPath, 'utf8')).toBe(successor);
      await expect(read(memoryPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      resume.resolve();
      await rm(lockPath, { force: true });
      await pending;
    }
    expect((await pending).exitCode).toBe(0);
    expect(await read(memoryPath, 'utf8')).toBe('must wait for successor\n');
  },
);

it('runs the packaged lock runtime outside the checkout', async () => {
  const commands = path.join(projectDir, 'isolated-plugin', 'commands');
  await cp(path.resolve('agentic/code/plugins/line-memory/commands'), commands, { recursive: true });
  const { runLineMemory: run } = await import(pathToFileURL(path.join(commands, 'line-memory.mjs')).href);
  expect((await run('add', ['standalone plugin fact'], projectDir)).exitCode).toBe(0);
  expect(await readFile(path.join(projectDir, '.aiwg/memory/line-memory.txt'), 'utf8'))
    .toBe('standalone plugin fact\n');
});

it('loads the installed addon runtime from dist without a source tree', async () => {
  const packageRoot = path.join(projectDir, 'installed-package');
  const commands = path.join(packageRoot, 'agentic/code/addons/line-memory/commands');
  await cp(path.resolve('agentic/code/addons/line-memory/commands'), commands, { recursive: true });
  const runtime = path.join(packageRoot, 'dist/src/utils/owner-lock.mjs');
  await mkdir(path.dirname(runtime), { recursive: true });
  await cp(path.resolve('src/utils/owner-lock.mjs'), runtime);
  const { runLineMemory: run } = await import(pathToFileURL(path.join(commands, 'line-memory.mjs')).href);
  expect((await run('add', ['installed addon fact'], projectDir)).exitCode).toBe(0);
  expect(await readFile(path.join(projectDir, '.aiwg/memory/line-memory.txt'), 'utf8'))
    .toBe('installed addon fact\n');
});

it.each([['addon', runLineMemory], ['plugin', runPlugin]] as const)(
  '%s retains all 25 writers when they contend to recover a dead generation', async (_site, run) => {
    const lockPath = path.join(projectDir, '.aiwg/memory/line-memory.lock');
    const abandoned = await acquireMemoryLock(lockPath);
    const ownerPath = path.join(lockPath, 'owner.json');
    const owner = JSON.parse(await readFile(ownerPath, 'utf8'));
    await writeFile(ownerPath, JSON.stringify({ ...owner, pid: 2_000_000_000 }));
    const kill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation((pid, ...args) => {
      if (pid === 2_000_000_000) throw Object.assign(new Error('owner exited'), { code: 'ESRCH' });
      return kill(pid, ...args);
    });
    const facts = Array.from({ length: 25 }, (_, index) => `recovered fact ${index}`);
    const outcomes = await Promise.all(facts.map(fact => run('add', [fact], projectDir)));
    expect(outcomes).toEqual(facts.map(() => expect.objectContaining({ exitCode: 0 })));
    const text = await readFile(path.join(projectDir, '.aiwg/memory/line-memory.txt'), 'utf8');
    expect(new Set(text.trim().split('\n'))).toEqual(new Set(facts));
    const metadata = JSON.parse(await readFile(path.join(projectDir, '.aiwg/memory/line-memory.meta.json'), 'utf8'));
    const active = Object.values(metadata.entries).filter((entry: any) => entry.status === 'active');
    expect(active).toHaveLength(25);
    expect(new Set(active.map((entry: any) => entry.value))).toEqual(new Set(facts));
    expect(() => abandoned.assertOwned()).toThrow(/ownership lost/);
  },
);

it.each([['addon', runLineMemory], ['plugin', runPlugin]] as const)(
  '%s reports live-lock timeouts as nonzero structured errors with recovery guidance', async (_site, run) => {
    const lockPath = path.join(projectDir, '.aiwg/memory/line-memory.lock');
    const lease = await acquireMemoryLock(lockPath);
    vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(30_001);
    try {
      const outcome = await run('add', ['blocked fact', '--json'], projectDir);
      expect(outcome.exitCode).toBe(1);
      const output = JSON.parse(String(vi.mocked(console.log).mock.calls[0][0]));
      expect(output.status).toBe('error');
      expect(output.error.message).toContain(lockPath);
      expect(output.error.message).toContain('retry');
      lease.assertOwned();
      await expect(readFile(path.join(projectDir, '.aiwg/memory/line-memory.txt'), 'utf8'))
        .rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await lease.release();
    }
  },
);

it.each([['addon', runLineMemory], ['plugin', runPlugin]] as const)(
  '%s acquires normally when an observed owner releases before a recovery claim', async (_site, run) => {
    const lockPath = path.join(projectDir, '.aiwg/memory/line-memory.lock');
    await acquireMemoryLock(lockPath);
    const directory = path.resolve(path.dirname(lockPath), readlinkSync(lockPath));
    const kill = process.kill.bind(process);
    let observations = 0;
    vi.spyOn(process, 'kill').mockImplementation((pid, ...args) => {
      if (pid === process.pid && ++observations === 2) {
        // The first observation is orphan sweeping. The second checks the
        // referenced owner for takeover: release it exactly at that boundary.
        unlinkSync(lockPath);
        rmSync(directory, { recursive: true });
        throw Object.assign(new Error('owner released and exited'), { code: 'ESRCH' });
      }
      return kill(pid, ...args);
    });
    const outcome = await run('add', ['after normal handoff'], projectDir);
    expect(observations).toBeGreaterThanOrEqual(2);
    expect(outcome).toEqual(expect.objectContaining({ exitCode: 0 }));
    expect(await readFile(path.join(projectDir, '.aiwg/memory/line-memory.txt'), 'utf8'))
      .toBe('after normal handoff\n');
  },
);
