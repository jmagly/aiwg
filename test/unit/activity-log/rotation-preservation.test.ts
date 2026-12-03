/** Raw history preservation through the existing rotation path (#4674). */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../../src/activity-log/cli.js';
import { initStorage, resetStorage, resolveStorage } from '../../../src/storage/index.js';

const unknown = [
  '## [2026-06-15 04:33] enrich | an operation name outside the known list',
  '## [2026-10-29T05:15Z] update | ISO timestamp',
  '## [2026-07-17 00:24 ] promote | stray space',
  '2026-09-12T08:26:00Z | lane-a | a line without the heading marker',
  '## [2026-02-30 10:00] update | impossible date',
];
// Deliberately out of timestamp order; selection remains by recognized entry
// timestamp, but neither output may reorder the original lines.
const headers = [
  '##  [2026-06-02 10:00] update  |  first — é🙂  ',
  '## [2026-05-01 10:00] create | second',
  '## [2026-06-01 10:00] deploy | third',
];

let root: string;
let logPath: string;
let stdout: string[];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'aiwg-rotation-preservation-'));
  vi.stubEnv('HOME', root);
  logPath = join(root, '.aiwg/activity.log');
  await fs.mkdir(join(root, '.aiwg'));
  resetStorage();
  await initStorage(root);
  stdout = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => stdout.push(args.join(' ')));
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 5, 3, 10));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetStorage();
  await fs.rm(root, { recursive: true, force: true });
});

async function checkRotation(
  prefix: string, blocks: string[], args: string[], kept: number[], archivePath = 'archive.log'
): Promise<void> {
  const input = prefix + blocks.join('');
  await fs.writeFile(logPath, input);
  await main(['rotate', ...args]);
  const archive = args.includes('--to')
    ? join(root, '.aiwg', archivePath)
    : join(root, '.aiwg/archive/activity-log', (await fs.readdir(join(root, '.aiwg/archive/activity-log')))[0]);
  const archived = blocks.filter((_, i) => !kept.includes(i));
  // Exact byte comparisons cover duplicate unknown lines, whitespace, Unicode,
  // CRLF, telemetry, and original order, rather than mere substring presence.
  expect(await fs.readFile(archive)).toEqual(Buffer.from(prefix + archived.join('')));
  const live = await fs.readFile(logPath, 'utf8');
  const retained = blocks.filter((_, i) => kept.includes(i)).join('');
  const separator = retained && !retained.endsWith('\n') ? '\n' : '';
  expect(live.slice(0, retained.length)).toBe(retained);
  expect(live.slice(retained.length)).toMatch(new RegExp(
    `^${separator}## \\[.*\\] archive \\| activity-log rotated, archived ${archived.length} entries to .*\\n$`
  ));
  expect(stdout).toContain(`  Retained ${kept.length} entr${kept.length === 1 ? 'y' : 'ies'} inline`);
}

describe('rotation preserves unrecognized lines', () => {
  it.each(unknown)('preserves %s at the start, between entries and at the end', async line => {
    const prefix = `${line}\r\n\n`;
    const blocks = headers.map(header => `${header}\r\n${line}\r\n`);
    await checkRotation(prefix, blocks, ['--keep-last', '1', '--to', 'archive.log'], [0]);
  });

  it.each([
    { args: [], kept: [] },
    { args: ['--keep-last', '1'], kept: [0] },
    { args: ['--keep-last', '2'], kept: [0, 2] },
    { args: ['--keep-last', '2d'], kept: [0, 2] },
    { args: ['--to', 'custom/history.log'], kept: [], archivePath: 'custom/history.log' },
  ])('counts only recognized entries and preserves all shapes with $args', async ({ args, kept, archivePath }) => {
    const continuation = unknown.join('\n') + '\naiwg-telemetry: {"synthetic":"continuation"}\n\n';
    const blocks = headers.map(header => `${header}\n${continuation}`);
    await checkRotation(continuation, blocks, args, kept, archivePath);
  });

  it.each(['1', '2d'])('preserves an unterminated final continuation with --keep-last %s', async keep => {
    const blocks = [headers[1] + '\n' + unknown[1] + '\n', headers[0] + '\n' + unknown[4]];
    await checkRotation(unknown[0] + '\n', blocks, ['--keep-last', keep, '--to', 'archive.log'], [1]);
  });

  it('preserves an unterminated final continuation when archiving everything', async () => {
    await checkRotation('', [headers[0] + '\n' + unknown[4]], ['--to', 'archive.log'], []);
  });

  it.each(['3', '100d'])('leaves prefix and all history unchanged when --keep-last %s retains everything', async keep => {
    const input = unknown.join('\r\n') + '\r\n' + headers.join('\n') + '\n' + unknown[4];
    await fs.writeFile(logPath, input);
    await expect(main(['rotate', '--keep-last', keep])).rejects.toThrow(/Nothing to archive/);
    expect(await fs.readFile(logPath)).toEqual(Buffer.from(input));
    expect(await fs.readdir(join(root, '.aiwg'))).toEqual(['activity.log']);
  });

  it.each([{ args: [] }, { args: ['--keep-last', '1'] }, { args: ['--keep-last', '2d'] }])
  ('leaves an unrecognized-only log unchanged with $args', async ({ args }) => {
    const input = '\n' + unknown.join('\r\n') + '\n';
    await fs.writeFile(logPath, input);
    await expect(main(['rotate', ...args])).rejects.toThrow(/Nothing to rotate/);
    expect(await fs.readFile(logPath)).toEqual(Buffer.from(input));
    expect(await fs.readdir(join(root, '.aiwg'))).toEqual(['activity.log']);
  });

  it.each(['show', 'stats'])('continues to ignore all shapes in %s without rewriting history', async command => {
    const input = unknown.join('\n') + '\n' + headers[1] + '\n' + unknown.join('\n');
    await fs.writeFile(logPath, input);
    await main([command]);
    if (command === 'show') expect(stdout).toEqual([headers[1]]);
    else expect(stdout.join('\n')).toContain('Total entries: 1');
    expect(await fs.readFile(logPath)).toEqual(Buffer.from(input));
  });
});

describe('rotation write failure safety', () => {
  it.each(['archive', 'live'])('keeps the original bytes after a partial %s write fails', async destination => {
    const input = unknown.join('\n') + '\n' + headers.join('\n') + '\n' + unknown[4];
    await fs.writeFile(logPath, input);
    // Fail a real filesystem temporary-file write after writing a partial body.
    // This verifies the existing adapter's commit behavior, not a mock that
    // simply rejects before it could truncate anything.
    const open = fs.open.bind(fs);
    let writes = 0;
    vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      if (typeof args[1] === 'number' && (args[1] & constants.O_WRONLY)) {
        const write = handle.writeFile.bind(handle);
        vi.spyOn(handle, 'writeFile').mockImplementationOnce(async (...writeArgs) => {
          writes++;
          if (writes === (destination === 'archive' ? 1 : 2)) {
            await handle.write('partial');
            throw new Error('synthetic disk full');
          }
          await write(...writeArgs);
        });
      }
      return handle;
    });
    await expect(main(['rotate', '--keep-last', '1', '--to', 'archive.log'])).rejects.toThrow('synthetic disk full');
    expect(writes).toBe(destination === 'archive' ? 1 : 2);
    expect(await fs.readFile(logPath)).toEqual(Buffer.from(input));
    if (destination === 'archive') {
      await expect(fs.readFile(join(root, '.aiwg/archive.log'))).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      expect(await fs.readFile(join(root, '.aiwg/archive.log'), 'utf8')).toContain(headers[1]);
    }
  });

  it('keeps retained history and archive if the final rotation-record append fails', async () => {
    await fs.writeFile(logPath, headers[1] + '\n' + headers[0] + '\n');
    const adapter = await resolveStorage('activity_log');
    vi.spyOn(adapter, 'append').mockRejectedValueOnce(new Error('synthetic append failure'));
    await expect(main(['rotate', '--keep-last', '1', '--to', 'archive.log'])).rejects.toThrow('synthetic append failure');
    expect(await fs.readFile(logPath, 'utf8')).toBe(headers[0] + '\n');
    expect(await fs.readFile(join(root, '.aiwg/archive.log'), 'utf8')).toBe(headers[1] + '\n');
  });
});
