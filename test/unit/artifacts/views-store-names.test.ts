/** Regression coverage for result path name validation (#4867). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { main } from '../../../src/artifacts/views/cli.js';
import { getResult, putResult, resolveViewsRoot } from '../../../src/artifacts/views/store.js';
import type { ViewResultMeta } from '../../../src/artifacts/views/types.js';

const invalidNames = ['../x', '../../escaped', 'a/b', 'absolute'];
const result = { private: 'must not be read through an invalid name' };
const meta: ViewResultMeta = {
  name: 'sample-view',
  builtAt: '2026-12-08T00:00:00Z',
  builtBy: 'rlm-batch',
  inputCount: 1,
  cacheHits: 0,
  cacheMisses: 1,
  durationMs: 1,
  inputHashes: ['a'.repeat(64)],
};

// Record directories and file contents so rejected operations cannot create or
// overwrite results, including paths outside the views root but inside the sandbox.
function snapshot(directory: string): unknown[] {
  return readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(entry => [entry.name, entry.isDirectory()
      ? snapshot(join(directory, entry.name))
      : readFileSync(join(directory, entry.name), 'utf8')]);
}

describe('view result names', () => {
  let sandbox: string;
  let root: string;
  let previousExitCode: typeof process.exitCode;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'aiwg-views-names-'));
    const project = join(sandbox, 'project');
    root = resolveViewsRoot(project);
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = previousExitCode;
    vi.restoreAllMocks();
    rmSync(sandbox, { recursive: true, force: true });
  });

  function nameFor(input: string): string {
    return input === 'absolute' ? join(sandbox, 'absolute') : input;
  }

  // Mirror the vulnerable path construction using only paths inside our temp
  // sandbox. Parent fixtures let current main reach the actual read/write calls.
  function fixturePaths(name: string): string[] {
    const paths = [
      join(root, 'results', `${name}.json`),
      join(root, 'results', `${name}.meta.json`),
    ];
    mkdirSync(join(root, 'results'), { recursive: true });
    for (const file of paths) mkdirSync(dirname(file), { recursive: true });
    return paths;
  }

  function seedResult(name: string): void {
    const [resultFile, metaFile] = fixturePaths(name);
    writeFileSync(resultFile, JSON.stringify(result));
    writeFileSync(metaFile, JSON.stringify(meta));
  }

  it.each(invalidNames)('putResult rejects %s without writing files', input => {
    const name = nameFor(input);
    fixturePaths(name);
    const before = snapshot(sandbox);

    expect.soft(() => putResult(root, name, result, meta)).toThrow(`Invalid view name: ${name}`);
    expect(snapshot(sandbox)).toEqual(before);
  });

  it('putResult rejects traversal before creating a missing views root', () => {
    const before = snapshot(sandbox);
    expect.soft(() => putResult(root, '../x', result, meta)).toThrow('Invalid view name: ../x');
    expect(snapshot(sandbox)).toEqual(before);
  });

  describe.each([false, true])('getResult with stored files: %s', stored => {
    it.each(invalidNames)('rejects %s', input => {
      const name = nameFor(input);
      if (stored) seedResult(name);
      const before = snapshot(sandbox);

      expect.soft(() => getResult(root, name)).toThrow(`Invalid view name: ${name}`);
      expect(snapshot(sandbox)).toEqual(before);
    });
  });

  describe.each([{ flags: [] }, { flags: ['--json'] }])('CLI show flags: $flags', ({ flags }) => {
    it.each(invalidNames)('rejects %s without disclosing stored results', async input => {
      const name = nameFor(input);
      seedResult(name);
      const before = snapshot(sandbox);
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});

      await main(['show', name, ...flags]);

      expect.soft(process.exitCode).toBe(1);
      expect.soft(error).toHaveBeenCalledExactlyOnceWith(`Invalid view name: ${name}`);
      expect.soft(output).not.toHaveBeenCalled();
      expect(snapshot(sandbox)).toEqual(before);
    });
  });
});
