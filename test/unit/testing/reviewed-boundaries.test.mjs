import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { globSync } from 'glob';
import { inspectReviewedBoundaries, reviewedBoundaries } from '../../../tools/testing/reviewed-boundaries.mjs';
import { runRegistrationGate } from '../../../tools/testing/check-test-registration.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const roots = [];
function put(root, file, body) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), body);
}
function copyBoundary(root, entry) {
  for (const file of new Set([entry.path, entry.owner.source, ...entry.evidence.map(item => item.path)])) {
    put(root, file, fs.readFileSync(path.join(repo, file)));
  }
}
function temporary() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-boundary-'));
  roots.push(root);
  return root;
}
function inspect(root, entries) {
  return inspectReviewedBoundaries(root, entries, globSync(['**/*.{mjs,ts,json}', '.gitea/workflows/*.yml'], { cwd: root }));
}
function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, HOME: path.join(root, 'temp-home'), GIT_CONFIG_NOSYSTEM: '1' } });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
}
function gateProject(entries = []) {
  const root = path.join(temporary(), 'checkout');
  fs.mkdirSync(root);
  for (const entry of entries) copyBoundary(root, entry);
  put(root, '.gitignore', 'temp-home/\n');
  put(root, 'package.json', JSON.stringify({ type: 'module', scripts: { test: 'vitest run --config config/vitest.config.js' } }));
  put(root, 'config/test-lanes.mjs', `export const nodeFiles = []; export const reviewedDispositions = ${JSON.stringify(entries)};`);
  put(root, 'config/vitest.config.js', "export default { test: { include: ['test/control.test.ts'] } };");
  put(root, 'test/control.test.ts', "import { it } from 'vitest'; throw new Error('MUST_NOT_EXECUTE'); it('control', () => {});");
  put(root, '.gitea/workflows/ci.yml', 'jobs:\n  test:\n    steps:\n      - run: npm test\n');
  git(root, ['init', '-q']);
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=Boundary Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']);
  return root;
}
async function gate(root) {
  process.exitCode = 0;
  const report = await runRegistrationGate(root, { census: true });
  const status = process.exitCode;
  process.exitCode = 0;
  return { report, status };
}
afterEach(() => {
  process.exitCode = 0;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('reviewed runner boundaries', () => {
  it('binds all eight real reviewed boundaries to current source evidence', () => {
    const report = inspect(repo, reviewedBoundaries);
    expect(report.errors).toEqual([]);
    expect(report.records).toHaveLength(8);
    for (const record of report.records) {
      expect(record.reviewStatus).toBe('reviewed boundary');
      expect(record.bindings.length).toBeGreaterThanOrEqual(2);
      expect(record.bindings.every(binding => /^sha256:[a-f0-9]{64}$/.test(binding.sourceHash))).toBe(true);
    }
    expect(report.records.filter(entry => entry.owner.kind === 'manual').map(entry => entry.owner.id)).toEqual(['manual', 'manual', 'manual']);
  });

  it.each(reviewedBoundaries)('rejects missing files and stale owner references for $path, then restores', entry => {
    const root = temporary();
    copyBoundary(root, entry);
    expect(inspect(root, [entry]).errors).toEqual([]);
    fs.unlinkSync(path.join(root, entry.path));
    expect(inspect(root, [entry]).errors.join('\n')).toContain('stale/invalid reviewed disposition');
    copyBoundary(root, entry);
    const owner = path.join(root, entry.owner.source);
    fs.writeFileSync(owner, fs.readFileSync(owner, 'utf8').replaceAll(entry.owner.reference, 'removed-reference'));
    expect(inspect(root, [entry]).errors.join('\n')).toMatch(/no longer (references|invokes)/);
    copyBoundary(root, entry);
    expect(inspect(root, [entry]).errors).toEqual([]);
  });

  it('rejects a formerly valid scaffold when cases or a consumer appear', () => {
    const entry = reviewedBoundaries.find(entry => entry.scaffold);
    const root = temporary();
    copyBoundary(root, entry);
    fs.appendFileSync(path.join(root, entry.path), "\nit('added case', () => {});\n");
    expect(inspect(root, [entry]).errors.join('\n')).toContain('now declares test cases');
    copyBoundary(root, entry);
    put(root, 'test/conformance/executor-v1/consumer.test.mjs', "import './runner.mjs';");
    expect(inspect(root, [entry]).errors.join('\n')).toContain('now imported by');
    fs.unlinkSync(path.join(root, 'test/conformance/executor-v1/consumer.test.mjs'));
    expect(inspect(root, [entry]).errors).toEqual([]);
  });

  it.each([reviewedBoundaries[0], reviewedBoundaries[3]])('rejects a removed CI command for $path even when retained in a comment', entry => {
    const root = temporary();
    copyBoundary(root, entry);
    const workflow = entry.evidence.find(item => item.path.endsWith('.yml'));
    put(root, workflow.path, `# ${workflow.includes[0]}\njobs:\n  test:\n    steps:\n      - run: node --version\n`);
    expect(inspect(root, [entry]).errors.join('\n')).toContain('evidence no longer references');
    copyBoundary(root, entry);
    expect(inspect(root, [entry]).errors).toEqual([]);
  });

  it('keeps the manual lane distinct and fails an automatic invocation or stale disposition in actual lint mode', async () => {
    const entry = reviewedBoundaries.find(entry => entry.path === 'src/mcp/test-simple.mjs');
    const root = gateProject([entry]);
    const first = await gate(root);
    expect(first.status).toBe(0);
    expect(first.report.census.totals.byRunner.manual).toBe(1);
    expect(first.report.census.totals.byOwnershipKind.manual).toBe(1);
    const owner = path.join(root, entry.owner.source);
    fs.writeFileSync(owner, fs.readFileSync(owner, 'utf8').replaceAll(entry.owner.reference, 'removed'));
    const stale = await gate(root);
    expect(stale.status).toBe(1);
    expect(stale.report.errors.join('\n')).toContain('Owner no longer references file');
    copyBoundary(root, entry);
    fs.appendFileSync(path.join(root, '.gitea/workflows/ci.yml'), `      - run: node ${entry.path}\n`);
    const automated = await gate(root);
    expect(automated.status).toBe(1);
    expect(automated.report.errors.join('\n')).toContain('Manual boundary now invoked');
    put(root, '.gitea/workflows/ci.yml', 'jobs:\n  test:\n    steps:\n      - run: npm test\n');
    expect((await gate(root)).status).toBe(0);
  });

  it('rejects CI reachability through a manual package alias while allowing the local alias', async () => {
    const entry = reviewedBoundaries.find(entry => entry.path === 'src/mcp/test-simple.mjs');
    const root = gateProject([entry]);
    const pkgPath = path.join(root, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.scripts['harness:manual'] = `node ${entry.path}`;
    put(root, 'package.json', JSON.stringify(pkg));
    expect((await gate(root)).status).toBe(0);
    fs.appendFileSync(path.join(root, '.gitea/workflows/ci.yml'), '      - run: npm run harness:manual\n');
    const automated = await gate(root);
    expect(automated.status).toBe(1);
    expect(automated.report.errors.join('\n')).toContain('Manual boundary now invoked by package.json');
    put(root, '.gitea/workflows/ci.yml', 'jobs:\n  test:\n    steps:\n      - run: npm test\n');
    expect((await gate(root)).status).toBe(0);
  });

  it('runs with an unwritable parent and no output directory without changing the checkout', async () => {
    const root = gateProject();
    const parent = path.dirname(root);
    // A file at the old default destination also rejects writes when run as root.
    put(parent, 'test-results', 'not a directory');
    const before = fs.readdirSync(root, { recursive: true }).sort();
    fs.chmodSync(parent, 0o555);
    try {
      const result = await gate(root);
      expect(result.status).toBe(0);
      expect(result.report.census.output).toBeNull();
      expect(fs.readdirSync(root, { recursive: true }).sort()).toEqual(before);
      expect(fs.readFileSync(path.join(parent, 'test-results'), 'utf8')).toBe('not a directory');
    } finally { fs.chmodSync(parent, 0o755); }
  });

  it.each([
    ['apps/cockpit/new/src/smoke.mjs', "import assert from 'node:assert/strict'; assert.equal(1, 1);"],
    ['test/fixtures/testing-quality/other/test_native_extension.py', 'def test_unlisted():\n    assert True\n'],
    ['tools/ci/other-api-test.rs', '#[tokio::test]\nasync fn unlisted() {}'],
    ['tools/ralph-external/other-provider-test.sh', '#!/bin/sh\nexit 0\n'],
    ['tools/cli/test-other-display.mjs', 'console.log("manual-looking harness");'],
    ['src/mcp/test-other.mjs', 'console.log("custom harness");'],
    ['test/conformance/other/runner.mjs', "import { describe } from 'vitest'; describe('unlisted', () => {});"],
  ])('fails an unlisted neighbour %s and restores after removing it', async (file, body) => {
    const root = gateProject();
    expect((await gate(root)).status).toBe(0);
    put(root, file, body);
    const wrong = await gate(root);
    expect(wrong.status).toBe(1);
    expect(wrong.report.errors.some(error => error.startsWith(`${file}:`))).toBe(true);
    fs.unlinkSync(path.join(root, file));
    expect((await gate(root)).status).toBe(0);
  });
});
