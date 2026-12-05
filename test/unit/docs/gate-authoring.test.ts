import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { artifactDigest } from '../../../src/decision/validate.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const page = 'development/gate-authoring-example.md';
const roots: string[] = [];
afterEach(() => {
  for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const read = (file: string) => readFileSync(file, 'utf8');
const json = (file: string) => JSON.parse(read(file));

describe('gate authoring documentation', () => {
  it('runs every documented command and retains a pinned, floor-governed diagnostic report', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aiwg-gate-doc-test-'));
    roots.push(directory);
    const home = join(directory, 'home');
    const temporary = join(directory, 'tmp');
    mkdirSync(home);
    mkdirSync(temporary);
    // A local project marker makes the test independent of ancestors above TMPDIR.
    mkdirSync(join(directory, '.aiwg'));
    writeFileSync(join(directory, '.aiwg/aiwg.config'), '{}\n');
    const markdown = read(join(root, 'docs', page));
    const blocks = [...markdown.matchAll(/```bash\n([\s\S]*?)\n```/g)].map(match => match[1]);
    expect(blocks).toHaveLength(2);
    const guide = read(join(root, 'docs/decision/gate-pack-authoring.md'));
    const referenceCommands = [...guide.matchAll(/```sh\n([\s\S]*?)\n```/g)].map(match => match[1]);
    expect(referenceCommands).toHaveLength(1);
    // Bind `aiwg` to this checkout's built CLI, keeping the documented arguments intact.
    const script = [
      'set -eu',
      'aiwg() { node "$AIWG_ROOT/bin/aiwg.mjs" "$@"; }',
      ...blocks,
      ...referenceCommands,
    ].join('\n');
    const stdout = execFileSync('bash', ['-c', script], {
      cwd: directory, encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, AIWG_ROOT: root, HOME: home, XDG_CONFIG_HOME: join(home, '.config'),
        TMPDIR: temporary, AIWG_ARTIFACTS_PATH: join(directory, 'artifacts') },
    });
    const example = stdout.match(/^Example workspace: (.+)$/m)?.[1];
    expect(example).toBeTruthy();
    expect(dirname(example!)).toBe(temporary);
    const binding = json(join(example!, 'binding.json'));
    const report = json(join(example!, 'report.json'));
    const trusted = read(join(example!, 'trusted-binding-digest.txt')).trim();
    expect(trusted).toBe(artifactDigest(binding));
    expect(report).toMatchObject({
      kind: 'GateReport', decision: 'HOLD', attestation: 'offline-cli',
      binding: { digest: trusted }, floors: { mode: 'applied' },
      ceilings: { packOutcome: 'HOLD', upstreamCeiling: 'HOLD', bindingCeiling: 'HOLD' },
    });
    expect(report.gateEvidence).toContainEqual(expect.objectContaining({
      gateId: 'blocking-events', slice: 'blocking', status: 'pass', outcome: 'PROMOTE',
    }));
    expect(report.packs.map((pin: { id: string }) => pin.id)).toEqual([
      'project:authoring-counter', 'aiwg:decision-engine/integrity-ceiling',
    ]);
    expect(stdout.match(/"valid": true/g)).toHaveLength(4);
    expect(stdout).toContain('aiwg:decision-engine/integrity-ceiling');
    expect(json(join(example!, 'discovered-packs.json')).results).toContainEqual(expect.objectContaining({
      type: 'gate-pack', name: 'aiwg:decision-engine/integrity-ceiling',
    }));
    const listed = JSON.parse(execFileSync(process.execPath, [join(root, 'bin/aiwg.mjs'),
      'gates', 'list', '--namespace', 'project', '--pack-dir', 'counter.gatepack.json'], {
      cwd: example, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, HOME: join(example!, 'home'), XDG_CONFIG_HOME: join(example!, 'home/.config'),
        AIWG_ARTIFACTS_PATH: join(directory, 'artifacts') },
    }));
    expect(listed.schema).toBe('aiwg-gates-list/v1');
    expect(listed.packs).toEqual([expect.objectContaining({
      id: 'project:authoring-counter', version: '1.0.0', namespace: 'project', gates: 1,
      digest: binding.spec.packs[0].digest, resolvedDigest: binding.spec.packs[0].resolvedDigest,
    })]);
    // An observed blocking failure must override both diagnostic HOLD ceilings.
    const metrics = json(join(example!, 'metrics.json'));
    metrics.providers['test.proportion/v1'].metrics['false-ready'].bySlice.blocking.events = 1;
    metrics.providers['test.proportion/v1'].metrics['false-ready'].pooled.events = 1;
    writeFileSync(join(example!, 'metrics.json'), JSON.stringify(metrics));
    const failed = execFileSync(process.execPath, [join(root, 'bin/aiwg.mjs'), 'gates', 'evaluate',
      '--binding', 'binding.json', '--metrics', 'metrics.json', '--holdout', 'holdout.json',
      '--upstream', 'upstream.json', '--now', '2026-09-03T00:00:00.000Z',
      '--trusted-binding-digest', trusted, '--pack-dir', 'counter.gatepack.json'], {
      cwd: example, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, HOME: join(example!, 'home'), XDG_CONFIG_HOME: join(example!, 'home/.config'),
        AIWG_ARTIFACTS_PATH: join(directory, 'artifacts') },
    });
    expect(JSON.parse(failed)).toMatchObject({ decision: 'ROLLBACK' });
  }, 150_000);

  it('publishes the example and links only to published pages', () => {
    const manifest = json(join(root, 'docs/_manifest.json'));
    expect(manifest.sections).toContainEqual(expect.objectContaining({ file: page }));
    const published = new Set(manifest.sections.map((section: { file?: string }) => section.file));
    for (const match of read(join(root, 'docs', page)).matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      const target = resolve(root, 'docs', dirname(page), match[1]);
      expect(published.has(target.slice(join(root, 'docs').length + 1)), match[1]).toBe(true);
    }
    expect(read(join(root, 'docs/decision/gate-pack-authoring.md'))).toContain('(../development/gate-authoring-example.md)');
    expect(read(join(root, 'docs/decision/README.md'))).toContain('(../development/gate-authoring-example.md)');
  });
});
