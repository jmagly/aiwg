import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inventoryCensus, writeCensus } from '../../../tools/testing/test-census.mjs';
import { cohortFor } from '../../../tools/testing/census-policy.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const roots = [];
const nodeBody = "import { test } from 'node:test'; throw new Error('SOURCE_MUST_NOT_EXECUTE'); test('inert', () => {});\n";
const vitestBody = "import { it } from 'vitest'; it('inert', () => {});\n";
function command(root, args) {
  const child = spawnSync('git', ['-C', root, ...args], {
    env: { ...process.env, HOME: path.join(root, 'isolated-home'), GIT_CONFIG_NOSYSTEM: '1' },
    encoding: 'utf8', timeout: 10_000,
  });
  expect(child.error).toBeUndefined();
  expect(child.status, child.stderr).toBe(0);
  return child;
}
function put(root, file, body) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), body);
}
function project(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-census-'));
  roots.push(root);
  put(root, '.gitignore', 'ignored/\nisolated-home/\n');
  put(root, 'package.json', JSON.stringify({ type: 'module', scripts: {} }));
  for (const [file, body] of Object.entries(files)) put(root, file, body);
  command(root, ['init', '-q']);
  command(root, ['add', '.']);
  // Override signing and identity only in this temp repository invocation.
  command(root, ['-c', 'user.name=Census Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']);
  return root;
}
function registration(lanes = []) {
  return { files: [], errors: [], configuredLanes: lanes };
}
const lane = (files, id = 'config/vitest.config.js', runner = 'vitest') => ({ id, runner, files });
const census = (root, lanes = []) => inventoryCensus(root, registration(lanes));
afterEach(() => {
  process.exitCode = 0;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('Git-wide runner census', () => {
  it('includes tracked ignored files and nonignored new files, and excludes ignored new files', async () => {
    const root = project({ 'src/ordinary.ts': 'export const answer = 42;\n' });
    put(root, 'new/unsuffixed.mjs', nodeBody);
    put(root, 'ignored/noise.test.mjs', nodeBody);
    put(root, 'ignored/tracked.txt', 'tracked despite ignore');
    command(root, ['add', '-f', 'ignored/tracked.txt']);
    const report = await census(root);
    expect(report.files.map(row => row.path)).toEqual(['.gitignore', 'ignored/tracked.txt', 'new/unsuffixed.mjs', 'package.json', 'src/ordinary.ts']);
    expect(report.totals).toMatchObject({ files: 5, tracked: 4, new: 1 });
    expect(report.unresolved).toEqual([{ path: 'new/unsuffixed.mjs', reasons: ['Expected one execution owner, found 0.'] }]);
    expect(report.files.find(row => row.path === 'src/ordinary.ts')).toMatchObject({ role: 'non-test', cohort: null, reviewStatus: 'unreviewed' });
  });

  it('retains byte hashes and exact line counts with deterministic reruns and source invalidation', async () => {
    const root = project({ 'test/fixtures/empty.txt': '', 'test/fixtures/lines.txt': 'one\ntwo', 'src/data.ts': 'export const n = 1;\n' });
    const first = await census(root);
    expect(await census(root)).toEqual(first);
    for (const [file, count] of [['test/fixtures/empty.txt', 0], ['test/fixtures/lines.txt', 2], ['src/data.ts', 1]]) {
      const row = first.files.find(row => row.path === file);
      expect(row.lineCount).toBe(count);
      expect(row.sourceHash).toBe('sha256:' + createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex'));
      expect(row.reviewStatus).toBe('unreviewed');
    }
    put(root, 'src/data.ts', 'export const n = 2;\n');
    const changed = await census(root);
    expect(changed.populationHash).not.toBe(first.populationHash);
    expect(changed.revision).toBe(first.revision);
    expect(await census(root)).toEqual(changed);
  });

  it.each([
    ['apps/widget/entry.ts', nodeBody, 'node'],
    ['tools/probe/entry.mjs', nodeBody, 'node'],
    ['vscode-extension/probe.ts', "suite('host', () => { test('works', () => {}); });", 'mocha'],
    ['src/inline.ts', 'if (import.meta.vitest) { import.meta.vitest.it("inline", () => {}); }', 'vitest'],
    ['other/deep/probe.mjs', nodeBody, 'node'],
  ])('fails missing and duplicate ownership for %s and restores a single owner', async (file, body, runner) => {
    const root = project({ [file]: body });
    expect((await census(root)).unresolved).toEqual([{ path: file, reasons: ['Expected one execution owner, found 0.'] }]);
    const owned = lane([file], 'owner', runner);
    expect((await census(root, [owned])).unresolved).toEqual([]);
    expect((await census(root, [owned, lane([file], 'duplicate', runner)])).unresolved).toEqual([{ path: file, reasons: ['Expected one execution owner, found 2.'] }]);
    expect((await census(root, [owned])).unresolved).toEqual([]);
  });

  it('preserves fixtures, generated mirrors, ordinary source and ambiguous test-like filenames', async () => {
    const root = project({
      'test/fixtures/server.mjs': 'export const server = 1;',
      'test/helpers/create.ts': 'export const create = () => 1;',
      'agentic/code/plugins/example/test/check.test.mjs': nodeBody,
      'src/testing/generators/test-code-generator.ts': 'export class TestCodeGenerator {}',
      'src/mcp/test-simple.mjs': 'console.log("manual harness");',
      'src/strings.ts': 'const template = "import.meta.vitest";',
    });
    const report = await census(root);
    expect(report.files.find(row => row.path === 'test/fixtures/server.mjs').role).toBe('fixture/helper');
    expect(report.files.find(row => row.path === 'test/helpers/create.ts').role).toBe('fixture/helper');
    expect(report.files.find(row => row.path.includes('/plugins/')).role).toBe('generated mirror');
    expect(report.files.find(row => row.path === 'src/strings.ts').role).toBe('non-test');
    expect(report.unresolved.map(row => row.path)).toEqual(['src/mcp/test-simple.mjs']);
    expect(report.totals.byRunnerType.unresolved).toBe(1);
    expect(report.files.every(row => row.reviewStatus === 'unreviewed')).toBe(true);
    for (const row of report.files) {
      if (row.role === 'non-test') expect([row.cohort, row.cohortIssue]).toEqual([null, null]);
      else expect(row.cohort).toMatch(/^audit-/);
    }
    const totals = Object.values(report.totals.byCohort);
    expect(totals.reduce((sum, row) => sum + row.files, 0)).toBe(report.totals.candidates);
    expect(totals.reduce((sum, row) => sum + row.lines, 0)).toBe(report.files.filter(row => row.cohort).reduce((sum, row) => sum + row.lineCount, 0));
    expect(report.totals.byCohort['audit-00']).toEqual({ issue: 2317, files: 0, lines: 0 });
    expect(report.totals.byCohort['audit-13']).toEqual({ issue: 2316, files: 0, lines: 0 });
  });

  it('keeps product templates as non-tests while retaining executable example templates as inputs', async () => {
    const root = project({
      'agentic/code/addons/example/templates/plan.md': '# Product planning template\n',
      'agentic/code/addons/example/templates/oracle.example.test.mjs': nodeBody,
    });
    const report = await census(root);
    expect(report.unresolved).toEqual([]);
    expect(report.files.find(row => row.path.endsWith('/plan.md'))).toMatchObject({ role: 'non-test', reason: 'Product template asset without test discovery or a test-script entry point.' });
    expect(report.files.find(row => row.path.endsWith('/oracle.example.test.mjs')).role).toBe('fixture/helper');
  });

  it('reconciles manual script entry points with cwd and retains ambiguous aliases', async () => {
    const file = 'apps/widget/probe.mjs';
    const root = project({
      [file]: 'console.log("custom harness");',
      'apps/widget/package.json': JSON.stringify({ scripts: { 'test:manual': 'node probe.mjs' } }),
    });
    const report = await census(root);
    expect(report.unresolved).toEqual([]);
    expect(report.files.find(row => row.path === file)).toMatchObject({ role: 'executable test', owningRunnerConfigs: ['apps/widget/package.json#test:manual'], entryPoints: [{ cwd: 'apps/widget', command: 'node probe.mjs' }] });
    put(root, 'apps/widget/package.json', JSON.stringify({ scripts: { 'test:manual': 'node probe.mjs', 'test:other': 'node probe.mjs --other' } }));
    expect((await census(root)).unresolved[0].reasons).toContain('Multiple literal test entry points without a configured owning lane.');
  });

  it('does not treat coverage overlays as duplicate execution owners and rejects API mismatch', async () => {
    const file = 'test/unit/probe.test.mjs';
    const root = project({ [file]: vitestBody });
    const owner = lane([file]);
    const overlay = lane([file], 'config/vitest.testing-quality-coverage.config.js');
    expect((await census(root, [owner, overlay])).unresolved).toEqual([]);
    expect((await census(root, [lane([file], 'wrong', 'node')])).unresolved[0].reasons).toContain('Runner mismatch: vitest handed to node in wrong.');
    expect((await census(root, [owner])).unresolved).toEqual([]);
  });

  it('records deleted tracked files and escaping symlinks as unresolved', async () => {
    const root = project({ 'src/deleted.ts': 'export const x = 1;' });
    fs.unlinkSync(path.join(root, 'src/deleted.ts'));
    fs.symlinkSync(path.join(repo, 'package.json'), path.join(root, 'escape.json'));
    const report = await census(root);
    expect(report.unresolved.map(row => row.path)).toEqual(['escape.json', 'src/deleted.ts']);
    expect(report.unresolved[0].reasons[0]).toContain('escapes target root');
    expect(report.unresolved[1].reasons[0]).toContain('Unreadable candidate');
  });

  it('preserves malformed script manifests as unresolved and restores the valid baseline', async () => {
    const root = project({ 'packages/example/package.json': '{broken' });
    const broken = await census(root);
    expect(broken.unresolved).toHaveLength(1);
    expect(broken.unresolved[0].path).toBe('packages/example/package.json');
    expect(broken.unresolved[0].reasons[0]).toContain('Script reconciliation failed');
    put(root, 'packages/example/package.json', '{"scripts":{}}');
    expect((await census(root)).unresolved).toEqual([]);
  });

  it('writes only outside the repository, including when the requested parent is a symlink', async () => {
    const root = project();
    const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-census-output-'));
    roots.push(outputRoot);
    const report = await census(root);
    await expect(writeCensus(root, report)).rejects.toThrow('explicit external --output');
    await expect(writeCensus(root, report, path.join(root, 'test-results/ledger.json'))).rejects.toThrow('outside');
    fs.symlinkSync(root, path.join(outputRoot, 'inside'));
    await expect(writeCensus(root, report, path.join(outputRoot, 'inside/ledger.json'))).rejects.toThrow('outside');
    const output = await writeCensus(root, report, path.join(outputRoot, 'ledger.json'));
    expect(JSON.parse(fs.readFileSync(output, 'utf8'))).toEqual(report);
  });

  it('fails the actual lint mode for unresolved ownership and passes after restoring ownership', async () => {
    const file = 'test/control.test.mjs';
    const root = project({
      [file]: vitestBody,
      'config/test-lanes.mjs': 'export const nodeFiles = [];',
      'config/vitest.config.js': `export default { test: { include: ['${file}'] } };`,
      '.gitea/workflows/ci.yml': 'jobs:\n  test:\n    steps:\n      - run: npm test\n',
      'package.json': JSON.stringify({ type: 'module', scripts: { test: 'vitest run --config config/vitest.config.js' } }),
    });
    const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-census-gate-'));
    roots.push(outputRoot);
    const output = path.join(outputRoot, 'ledger.json');
    async function gate() {
      const { runRegistrationGate } = await import('../../../tools/testing/check-test-registration.mjs');
      const report = await runRegistrationGate(root, { census: true, output });
      const status = process.exitCode ?? 0;
      process.exitCode = 0;
      expect(fs.existsSync(output)).toBe(true);
      return { status, report };
    }
    expect((await gate()).status).toBe(0);
    put(root, 'new/unsuffixed.mjs', nodeBody);
    const wrong = await gate();
    expect(wrong.status).toBe(1);
    expect(wrong.report.errors).toContain('new/unsuffixed.mjs: census unresolved: Expected one execution owner, found 0.');
    fs.unlinkSync(path.join(root, 'new/unsuffixed.mjs'));
    expect((await gate()).status).toBe(0);
  });
});
