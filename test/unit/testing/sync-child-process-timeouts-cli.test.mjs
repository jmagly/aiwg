import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from '../../helpers/temp-dir.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { ALLOWLIST_RELATIVE_PATH } from '../../../tools/testing/check-sync-child-process-timeouts.mjs';

const gateScript = fileURLToPath(new URL('../../../tools/testing/check-sync-child-process-timeouts.mjs', import.meta.url));

describe('CLI — product-code report vs enforce mode (#3062)', () => {
  let fixtureRoot;

  afterEach(() => {
    if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
    fixtureRoot = undefined;
  });

  function writeFixture({ allowListEntries = [] } = {}) {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'aiwg-sync-spawn-gate-'));
    mkdirSync(join(fixtureRoot, 'src'), { recursive: true });
    mkdirSync(join(fixtureRoot, 'tools', 'testing'), { recursive: true });
    mkdirSync(join(fixtureRoot, 'bin'), { recursive: true });

    // One bounded (helper) call, one allow-listed interactive call, one plain violation.
    writeFileSync(
      join(fixtureRoot, 'src', 'example.ts'),
      [
        "import { boundedSpawnSync } from '../process/bounded-child-process.mjs';",
        'function ok() {',
        "  boundedSpawnSync('git', ['status'], 'quick');",
        '}',
        'function interactive() {',
        '  // sync-spawn: interactive editor-launch — opens $EDITOR',
        "  execSync('vi config.yaml', { stdio: 'inherit' });",
        '}',
        'function violation() {',
        "  spawnSync('git', ['status']);",
        '}',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(fixtureRoot, 'tools', 'testing', 'sync-spawn-allowlist.json'),
      JSON.stringify({ entries: allowListEntries }, null, 2),
    );
    return fixtureRoot;
  }

  it('report mode (default) never fails, even with product-code violations present', () => {
    const root = writeFixture({
      allowListEntries: [{ file: 'src/example.ts', anchor: 'editor-launch', kind: 'interactive', reason: 'test' }],
    });

    const result = spawnSync(process.execPath, [gateScript, '--root', root], { encoding: 'utf8', timeout: 30_000 });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('src: 1 unbounded (1 allow-listed interactive)');
  });

  it('--enforce-product fails when a non-allow-listed violation is present', () => {
    const root = writeFixture({
      allowListEntries: [{ file: 'src/example.ts', anchor: 'editor-launch', kind: 'interactive', reason: 'test' }],
    });

    const result = spawnSync(process.execPath, [gateScript, '--root', root, '--enforce-product'], { encoding: 'utf8', timeout: 30_000 });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("spawnSync has no positive timeout with SIGKILL, does not go through the bounded helper, and is not on the allow-list");
  });

  it('fails (even in report mode) on a stale allow-list entry', () => {
    const root = writeFixture({
      allowListEntries: [{ file: 'src/example.ts', anchor: 'editor-launch', kind: 'interactive', reason: 'test' }, { file: 'src/example.ts', anchor: 'nonexistent', kind: 'interactive', reason: 'stale' }],
    });

    const result = spawnSync(process.execPath, [gateScript, '--root', root], { encoding: 'utf8', timeout: 30_000 });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(ALLOWLIST_RELATIVE_PATH);
    expect(result.stderr).toContain('stale');
  });

  it('fails (even in report mode) on an allow-list entry with an unsupported kind', () => {
    const root = writeFixture({
      allowListEntries: [{ file: 'src/example.ts', anchor: 'editor-launch', kind: 'destructive', reason: 'bad kind' }],
    });

    const result = spawnSync(process.execPath, [gateScript, '--root', root], { encoding: 'utf8', timeout: 30_000 });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unsupported kind');
  });

  it('fails (even in report mode) on a duplicate allow-list entry (#3062 finding 16)', () => {
    const root = writeFixture({
      allowListEntries: [
        { file: 'src/example.ts', anchor: 'editor-launch', kind: 'interactive', reason: 'test' },
        { file: 'src/example.ts', anchor: 'editor-launch', kind: 'interactive', reason: 'duplicate' },
      ],
    });

    const result = spawnSync(process.execPath, [gateScript, '--root', root], { encoding: 'utf8', timeout: 30_000 });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('duplicate');
  });

  it('fails (even in report mode) on an ambiguous anchor attached to two different calls (#3062 finding 16)', () => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'aiwg-sync-spawn-gate-'));
    mkdirSync(join(fixtureRoot, 'src'), { recursive: true });
    mkdirSync(join(fixtureRoot, 'tools', 'testing'), { recursive: true });
    mkdirSync(join(fixtureRoot, 'bin'), { recursive: true });

    // Same anchor text reused on two distinct calls — the registry entry
    // cannot tell which one it is meant to exempt.
    writeFileSync(
      join(fixtureRoot, 'src', 'example.ts'),
      [
        'function first() {',
        '  // sync-spawn: interactive editor-launch — opens $EDITOR',
        "  execSync('vi config.yaml', { stdio: 'inherit' });",
        '}',
        'function second() {',
        '  // sync-spawn: interactive editor-launch — opens $EDITOR',
        "  execSync('vi other.yaml', { stdio: 'inherit' });",
        '}',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(fixtureRoot, 'tools', 'testing', 'sync-spawn-allowlist.json'),
      JSON.stringify({
        entries: [{ file: 'src/example.ts', anchor: 'editor-launch', kind: 'interactive', reason: 'test' }],
      }, null, 2),
    );

    const result = spawnSync(process.execPath, [gateScript, '--root', fixtureRoot], { encoding: 'utf8', timeout: 30_000 });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('ambiguous');
  });
  it('reports, without failing, an unbounded call in a benchmark source that checked-in evidence pins', async () => {
    const { loadEvidencePinnedBenchmarkSources, BENCHMARK_CLAIMS_RELATIVE_PATH } = await import('../../../tools/testing/check-sync-child-process-timeouts.mjs');
    const fsMod = await import('node:fs');
    const pathMod = await import('node:path');
    const osMod = await import('node:os');
    const root = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'aiwg-gate-pinned-'));
    try {
      fsMod.mkdirSync(pathMod.dirname(pathMod.join(root, BENCHMARK_CLAIMS_RELATIVE_PATH)), { recursive: true });
      fsMod.writeFileSync(pathMod.join(root, BENCHMARK_CLAIMS_RELATIVE_PATH), JSON.stringify({
        claims: [{ id: 'c', sourceFiles: ['tools/benchmarks/pinned.ts', 'src/not-a-benchmark.ts', 'tools/cli/also-not.mjs'] }],
      }));
      // Only files under tools/benchmarks/ that a claim lists are exempt.
      expect([...loadEvidencePinnedBenchmarkSources(root)]).toEqual(['tools/benchmarks/pinned.ts']);
      fsMod.mkdirSync(pathMod.join(root, 'tools/benchmarks'), { recursive: true });
      fsMod.writeFileSync(pathMod.join(root, 'tools/benchmarks/pinned.ts'), "spawnSync('child', []);\n");
      const run = () => spawnSync(process.execPath, [gateScript, '--root', root, '--enforce-product'], {
        encoding: 'utf8', timeout: 30_000,
      });
      const pinned = run();
      expect(pinned.error).toBeUndefined();
      expect(pinned.status).toBe(0);
      expect(pinned.stderr).toBe('');
      expect(pinned.stdout).toContain('total unbounded (non-allow-listed): 0');
      expect(pinned.stdout).toContain('evidence-pinned benchmark sources (reported, not enforced): tools/benchmarks/pinned.ts:1');

      // A listed nonbenchmark and an unlisted benchmark still fail enforcement.
      fsMod.mkdirSync(pathMod.join(root, 'src'), { recursive: true });
      fsMod.writeFileSync(pathMod.join(root, 'src/not-a-benchmark.ts'), "spawnSync('child', []);\n");
      fsMod.writeFileSync(pathMod.join(root, 'tools/benchmarks/unpinned.ts'), "spawnSync('child', []);\n");
      const violations = run();
      expect(violations.status).toBe(1);
      expect(violations.stderr).toContain('src/not-a-benchmark.ts:1: spawnSync');
      expect(violations.stderr).toContain('tools/benchmarks/unpinned.ts:1: spawnSync');
      expect(violations.stderr).not.toContain('tools/benchmarks/pinned.ts:1: spawnSync');
      fsMod.rmSync(pathMod.join(root, BENCHMARK_CLAIMS_RELATIVE_PATH));
      expect(loadEvidencePinnedBenchmarkSources(root).size).toBe(0);
      const unpinned = run();
      expect(unpinned.status).toBe(1);
      expect(unpinned.stderr).toContain('tools/benchmarks/pinned.ts:1: spawnSync');
    } finally {
      fsMod.rmSync(root, { recursive: true, force: true });
    }
  });
});

