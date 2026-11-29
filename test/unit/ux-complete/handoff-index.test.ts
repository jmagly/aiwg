// Exercise stage completeness and routed writes using offline synthetic records.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectUxHandoff, requiredUxFiles, UX_STAGES, writeUxHandoffIndex } from '../../../src/artifacts/ux-handoff-index.js';

const root = path.resolve(import.meta.dirname, '../../..');
const bundle = path.join(root, 'agentic/code/frameworks/ux-complete');
const fixture = (name = 'complete') => JSON.parse(fs.readFileSync(
  path.join(root, 'test/fixtures/ux-complete', `${name}.json`), 'utf8')) as Record<string, string>;
const now = new Date('2026-11-28T22:30:00Z');
const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-ux-index-'));
  temporary.push(base);
  const projectDir = path.join(base, 'project');
  fs.mkdirSync(projectDir);
  return { base, projectDir };
}
function populate(artifactRoot: string, records = fixture()) {
  const run = path.join(artifactRoot, 'ux/settings');
  fs.mkdirSync(run, { recursive: true });
  for (const [file, text] of Object.entries(records)) fs.writeFileSync(path.join(run, file), text);
  return run;
}

describe('UX handoff completeness', () => {
  it.each(['quick', 'standard', 'full'] as const)('%s has deterministic required files in both modes', tier => {
    const files = requiredUxFiles(tier, false);
    expect(files).toEqual(tier === 'quick' ? UX_STAGES.filter((_, i) => ![1, 2].includes(i)) : UX_STAGES);
    expect(requiredUxFiles(tier, true)).toEqual(files.filter(file => file !== '05-build.md'));
    for (const reviewOnly of [false, true]) {
      const records = fixture();
      records['00-brief.md'] = records['00-brief.md'].replace('Tier: standard', `Tier: ${tier}`)
        .replace('Review-only: false', `Review-only: ${reviewOnly}`);
      for (const file of UX_STAGES) if (!requiredUxFiles(tier, reviewOnly).includes(file)) delete records[file];
      expect(inspectUxHandoff(records).complete).toBe(true);
    }
  });
  it('rejects an unknown tier at the required-file API boundary', () => {
    expect(() => requiredUxFiles('typo' as 'quick', false)).toThrow('Unknown UX tier');
  });
  it('passes the complete fixture and lists each independent incomplete fixture gap', () => {
    expect(inspectUxHandoff(fixture()).gaps).toEqual([]);
    const result = inspectUxHandoff(fixture('incomplete'));
    expect(result.complete).toBe(false);
    expect(result.gaps.join('\n')).toMatch(/04-screens.md/);
    expect(result.gaps.join('\n')).toMatch(/Gate C/);
    expect(result.gaps.join('\n')).toMatch(/Blocking/);
  });
  it.each(UX_STAGES)('fails a missing or whitespace-only %s', file => {
    const records = fixture();
    delete records[file];
    expect(inspectUxHandoff(records).complete).toBe(false);
    records[file] = ' \n\t';
    expect(inspectUxHandoff(records).complete).toBe(false);
  });
  it.each(['Tier: typo', 'Tier: pending', 'Tier: quick\nTier: full',
    'Review-only: yes', 'Review-only: false\nReview-only: true'])('rejects malformed brief metadata %s', value => {
    const records = fixture();
    const name = value.startsWith('Tier:') ? 'Tier: standard' : 'Review-only: false';
    records['00-brief.md'] = records['00-brief.md'].replace(name, value);
    expect(inspectUxHandoff(records).complete).toBe(false);
  });
  it.each([['00-brief.md', 'A'], ['03-direction.md', 'B'], ['07-handoff.md', 'C']])(
    'requires an approved dated human gate in %s', (file, gate) => {
      for (const [from, to] of [['Decision: approved', 'Decision: rejected'],
        ['Decision: approved', 'Decision: approved\nDecision: pending'],
        ['Answer:', 'Not-answer:'], ['By: Fixture reviewer', 'By: pending'],
        ['Date: 2026-11-28', 'Date: 2026-02-30'], ['Date: 2026-11-28', 'Date: pending'],
        [`## Gate ${gate}`, '## Wrong section']]) {
        const records = fixture();
        records[file] = records[file].replace(from, to);
        expect(inspectUxHandoff(records).complete, `${gate}: ${to}`).toBe(false);
      }
    });
  it.each(['Blocking: keyboard trap', 'Blocking:', 'Blocking: pending',
    'Blocking: none\nBlocking: serious violation', 'Evidence gaps: missing screenshot',
    'Evidence gaps:', 'Evidence gaps: none\nEvidence gaps: pending'])('rejects verification gaps %s', value => {
    const records = fixture();
    const name = value.startsWith('Blocking:') ? 'Blocking: none' : 'Evidence gaps: none';
    records['06-verify.md'] = records['06-verify.md'].replace(name, value);
    expect(inspectUxHandoff(records).complete).toBe(false);
  });
  it('does not take a Blocking line from a comment or fenced example', () => {
    for (const replacement of ['<!--\nBlocking: none\n-->', '```markdown\nBlocking: none\n```',
      '<!--\nBlocking: none', '```markdown\nBlocking: none']) {
      const records = fixture();
      records['06-verify.md'] = records['06-verify.md'].replace('Blocking: none', replacement);
      expect(inspectUxHandoff(records).complete).toBe(false);
    }
  });
  it('requires recorded verification results even when the clearance lines say none', () => {
    const records = fixture();
    records['06-verify.md'] = records['06-verify.md'].replace('## Verification results', '## Not verified');
    expect(inspectUxHandoff(records).gaps.join('\n')).toContain('Verification results are missing');
  });
  it('leaves freshly copied templates incomplete and preserves all common sections', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(bundle, 'manifest.json'), 'utf8'));
    const records: Record<string, string> = {};
    for (const file of UX_STAGES) {
      const text = fs.readFileSync(path.join(bundle, 'templates', `ux-${file.replace('.md', '')}-template.md`), 'utf8');
      for (const section of ['Inputs', 'Capability owners', 'Result', 'Evidence', 'Open gaps']) {
        expect(text).toContain(`## ${section}`);
      }
      records[file] = text;
    }
    expect(inspectUxHandoff(records).complete).toBe(false);
    expect(manifest.memory.creates).toContainEqual(expect.objectContaining({ path: '.aiwg/ux/' }));
  });
});

describe('routed UX handoff index writes', () => {
  it.each(['local', 'pointer', 'environment'] as const)('writes to the %s root and logs completion once', mode => {
    const { projectDir, base } = setup();
    const external = path.join(base, 'external');
    const artifactRoot = mode === 'local' ? path.join(projectDir, '.aiwg') : external;
    populate(artifactRoot);
    if (mode !== 'local') fs.writeFileSync(path.join(projectDir, '.aiwg-location'), external);
    const env = mode === 'environment' ? { AIWG_ARTIFACTS_PATH: artifactRoot } : {};
    if (mode === 'environment') fs.writeFileSync(path.join(projectDir, '.aiwg-location'), '/missing/ignored');
    const options = { projectDir, slug: 'settings', now, env };
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = writeUxHandoffIndex(options);
      expect(result.complete).toBe(true);
      expect(result.artifactRoot).toBe(artifactRoot);
      const index = fs.readFileSync(result.indexPath, 'utf8');
      for (const file of UX_STAGES) expect(index).toContain(`](${file})`);
      expect(index).toContain('Status: Complete');
      expect(index).toContain('Quiet settings direction');
      expect(index).toContain('Simplify settings for keyboard users.');
      expect(index).toContain('| Local reviewer. |');
      expect(index).toContain('| Console, keyboard, WCAG');
      expect(index.match(/^# /gm)).toHaveLength(1);
    }
    expect(fs.readFileSync(path.join(artifactRoot, 'activity.log'), 'utf8').trim().split('\n')).toHaveLength(1);
    if (mode !== 'local') expect(fs.existsSync(path.join(projectDir, '.aiwg'))).toBe(false);
    fs.unlinkSync(path.join(artifactRoot, 'ux/settings/04-screens.md'));
    expect(writeUxHandoffIndex(options).complete).toBe(false);
    expect(fs.readFileSync(path.join(artifactRoot, 'ux/settings/index.md'), 'utf8')).toContain('Status: Incomplete');
  });
  it('writes incomplete gaps without a completion activity entry', () => {
    const { projectDir } = setup();
    const result = writeUxHandoffIndex({ projectDir, slug: 'settings', env: {}, now });
    expect(result.complete).toBe(false);
    expect(fs.readFileSync(result.indexPath, 'utf8')).toContain('Return to the stages');
    expect(fs.existsSync(path.join(result.artifactRoot, 'activity.log'))).toBe(false);
  });
  it('refuses unavailable external roots and never falls back', () => {
    const { projectDir, base } = setup();
    fs.writeFileSync(path.join(projectDir, '.aiwg-location'), path.join(base, 'offline'));
    expect(() => writeUxHandoffIndex({ projectDir, slug: 'settings', env: {} })).toThrow(/external.*unavailable/);
    expect(fs.existsSync(path.join(projectDir, '.aiwg'))).toBe(false);
    expect(fs.existsSync(path.join(base, 'offline'))).toBe(false);
  });
  it.each(['../escape', '/absolute', 'bad_slug', '', 'two/segments'])('refuses unsafe slug %s', slug => {
    const { projectDir } = setup();
    expect(() => writeUxHandoffIndex({ projectDir, slug, env: {} })).toThrow('kebab-case');
  });
  it('rejects symlink stage records and output paths', () => {
    const { projectDir, base } = setup();
    const artifactRoot = path.join(projectDir, '.aiwg');
    const run = populate(artifactRoot);
    const target = path.join(base, 'outside.md');
    fs.writeFileSync(target, 'unchanged');
    fs.unlinkSync(path.join(run, '04-screens.md'));
    fs.symlinkSync(target, path.join(run, '04-screens.md'));
    expect(writeUxHandoffIndex({ projectDir, slug: 'settings', env: {} }).complete).toBe(false);
    fs.unlinkSync(path.join(run, 'index.md'));
    fs.symlinkSync(target, path.join(run, 'index.md'));
    expect(() => writeUxHandoffIndex({ projectDir, slug: 'settings', env: {} })).toThrow('regular file');
    expect(fs.readFileSync(target, 'utf8')).toBe('unchanged');
  });
  it('runs the shipped runner offline with success, incomplete and usage exit codes', () => {
    const { projectDir, base } = setup();
    const artifactRoot = path.join(projectDir, '.aiwg');
    populate(artifactRoot);
    const run = (args: string[]) => {
      // File descriptors retain child output on hosts with restricted sync pipes.
      const stdout = path.join(base, 'stdout.log');
      const stderr = path.join(base, 'stderr.log');
      const out = fs.openSync(stdout, 'w');
      const err = fs.openSync(stderr, 'w');
      try {
        const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'),
          path.join(root, 'tools/ux/handoff-index.mjs'), ...args], {
          cwd: projectDir, stdio: ['ignore', out, err], timeout: 30_000,
          env: { ...process.env, HOME: base, AIWG_ARTIFACTS_PATH: artifactRoot, AIWG_RESOLVE_IMPL_FROM: 'src' },
        });
        return { ...result, stdout: fs.readFileSync(stdout, 'utf8'), stderr: fs.readFileSync(stderr, 'utf8') };
      } finally { fs.closeSync(out); fs.closeSync(err); }
    };
    const success = run(['settings', projectDir]);
    expect(success.status, `${success.stdout}\n${success.stderr}\n${success.error ?? ''}`).toBe(0);
    const incomplete = run(['missing', projectDir]);
    expect(incomplete.status).toBe(1);
    expect(JSON.parse(incomplete.stdout).complete).toBe(false);
    expect(run([]).status).toBe(2);
  });
});
