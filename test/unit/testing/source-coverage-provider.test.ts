// A file loaded both by Vitest and by a native import must keep its covered lines (#4960).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { separateNativeCopies } from '../../../tools/testing/source-coverage-provider.mjs';

const repo = path.resolve(import.meta.dirname, '../../..');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('separateNativeCopies', () => {
  const entry = (url: string, endOffset: number, startOffset: number) =>
    ({ url, startOffset, functions: [{ functionName: '', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset, count: 1 }] }] });
  const read = () => 'x'.repeat(10);
  it('keeps a transformed copy and gives a native copy its own URL', () => {
    const transformed = entry('file:///a.mjs', 50, 7);
    expect(separateNativeCopies([transformed], read)).toEqual([transformed]);
    expect(separateNativeCopies([entry('file:///a.mjs', 10, 0)], read)).toMatchObject([{ url: 'file:///a.mjs?aiwg-native-copy', startOffset: 0 }]);
  });
  it('tells two copies in one worker apart although both carry the transformed offset', () => {
    expect(separateNativeCopies([entry('file:///a.mjs', 50, 7), entry('file:///a.mjs', 10, 7)], read).map((item: any) => [item.url, item.startOffset]))
      .toEqual([['file:///a.mjs', 7], ['file:///a.mjs?aiwg-native-copy', 0]]);
  });
  it('drops a copy that matches neither text', () => {
    expect(separateNativeCopies([entry('file:///a.mjs', 12, 0)], read)).toEqual([]);
    expect(separateNativeCopies([entry('file:///a.mjs', 12, 0)], () => null)).toEqual([]);
  });
});

describe('coverage of a file loaded two ways', () => {
  const source = `export function pick(value) {
  if (typeof value !== 'string') {
    throw new Error('text required');
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return 'empty';
  }
  return trimmed;
}
`;
  const viaVitest = `import { expect, it } from 'vitest';
import { pick } from './source.mjs';
it('vitest copy', () => { expect(pick(' a ')).toBe('a'); });
`;
  const viaNode = `import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
it('native copy', async () => {
  await new Promise(resolve => setTimeout(resolve, Number(process.env.NATIVE_DELAY)));
  const native = await createRequire(import.meta.url)('./load.cjs')(pathToFileURL(import.meta.dirname + '/source.mjs').href);
  expect(() => native.pick(1)).toThrow('text required');
});
`;
  function measure(tests: Record<string, string>, delay: number) {
    const root = mkdtempSync(path.join(tmpdir(), 'aiwg-cov-')); roots.push(root);
    mkdirSync(path.join(root, 'out'));
    symlinkSync(path.join(repo, 'node_modules'), path.join(root, 'node_modules'));
    for (const [name, text] of Object.entries({ 'source.mjs': source, 'load.cjs': 'module.exports = url => import(url);\n', ...tests })) {
      writeFileSync(path.join(root, name), text);
    }
    writeFileSync(path.join(root, 'vitest.config.mjs'), `export default { test: { include: ['*.test.mjs'],
  coverage: { enabled: true, provider: 'custom', customProviderModule: ${JSON.stringify(path.join(repo, 'tools/testing/source-coverage-provider.mjs'))},
    include: ['source.mjs'], reporter: ['json'], reportsDirectory: 'out' } } };\n`);
    const result = spawnSync(process.execPath, [path.join(repo, 'node_modules/vitest/vitest.mjs'), 'run', '--root', root],
      { cwd: root, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', env: { ...process.env, NATIVE_DELAY: String(delay) } });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const report: any = Object.values(JSON.parse(readFileSync(path.join(root, 'out/coverage-final.json'), 'utf8')));
    expect(report).toHaveLength(1);
    return Object.fromEntries(Object.entries(report[0].statementMap).map(([id, at]: any) => [at.start.line, report[0].s[id]]));
  }
  it.each([0, 1500])('adds both copies on the right lines when the native test waits %i ms', delay => {
    expect(measure({ 'a.test.mjs': viaVitest, 'b.test.mjs': viaNode }, delay)).toEqual({ 2: 2, 3: 1, 5: 1, 6: 1, 7: 0, 9: 1 });
  }, 90_000);
  it('handles both copies inside one test file', () => {
    expect(measure({ 'a.test.mjs': viaVitest + viaNode.replace("import { expect, it } from 'vitest';\n", '') }, 0)).toEqual({ 2: 2, 3: 1, 5: 1, 6: 1, 7: 0, 9: 1 });
  }, 90_000);
});
