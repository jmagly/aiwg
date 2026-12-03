/** Calendar rejection and history preservation regressions for #4674. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../../src/activity-log/cli.js';
import { initStorage, resetStorage } from '../../../src/storage/index.js';

describe('activity-log calendar validation (#4674)', () => {
  let projectRoot: string;
  let logPath: string;
  let stdout: string[];

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'aiwg-activity-calendar-'));
    logPath = join(projectRoot, '.aiwg', 'activity.log');
    await mkdir(join(projectRoot, '.aiwg'));
    resetStorage();
    await initStorage(projectRoot);
    stdout = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdout.push(args.map(String).join(' '));
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetStorage();
    await rm(projectRoot, { recursive: true, force: true });
  });

  const repro = '## [2026-03-01 10:00] update | between\n'
    + '## [2026-03-05 10:00] update | after\n';
  const mixed = '## [2026-02-30 10:00] update | impossible day\n'
    + '## [2026-03-01 24:00] update | impossible hour\n'
    + repro;

  it.each(['2026-02-30', '2026-13-01', 'notadate'])
  ('rejects the issue repro --since %s without changing history', async (since) => {
    await writeFile(logPath, repro);
    await expect(main(['show', '--since', since])).rejects.toThrow(
      `--since must be YYYY-MM-DD (got "${since}")`
    );
    expect(stdout).toEqual([]);
    expect(await readFile(logPath, 'utf8')).toBe(repro);
  });

  it('includes March 1 with a valid inclusive --since', async () => {
    await writeFile(logPath, repro);
    await main(['show', '--since', '2026-03-01']);
    expect(stdout).toEqual(repro.trimEnd().split('\n').reverse());
    expect(await readFile(logPath, 'utf8')).toBe(repro);
  });

  it.each(['show', 'stats'])('skips impossible entries in %s without rewriting the file', async (command) => {
    await writeFile(logPath, mixed);
    await main([command]);
    if (command === 'show') {
      expect(stdout).toEqual(repro.trimEnd().split('\n').reverse());
    } else {
      expect(stdout.join('\n')).toContain('Total entries: 2');
      expect(stdout.join('\n')).toContain('2026-03-01 → 2026-03-05');
    }
    expect(await readFile(logPath, 'utf8')).toBe(mixed);
  });

  it('appends without pruning impossible entries', async () => {
    await writeFile(logPath, mixed);
    await main(['append', 'update', 'new entry']);
    const content = await readFile(logPath, 'utf8');
    expect(content.startsWith(mixed)).toBe(true);
    expect(content.slice(mixed.length)).toMatch(/^## \[.*\] update \| new entry\n$/);
  });

});
