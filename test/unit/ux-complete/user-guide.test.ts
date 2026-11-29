// Execute the published guide's handoff command against isolated happy and gap cases.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const guidePath = 'docs/frameworks/ux-complete/user-guide.md';
const guide = fs.readFileSync(path.join(root, guidePath), 'utf8');
const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function runGuide(records?: Record<string, string>, unavailableRoot = false) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-ux-article-'));
  temporary.push(base);
  const project = path.join(base, 'project with spaces');
  const home = path.join(base, 'home');
  const config = path.join(base, 'config');
  for (const dir of [project, home, config]) fs.mkdirSync(dir);
  const command = guide.match(/^node "\$AIWG_ROOT\/(tools\/ux\/handoff-index\.mjs)" ([a-z-]+)$/m);
  expect(command, 'published command must remain executable without a project-dir argument').not.toBeNull();
  const slug = command![2];
  if (records) {
    const run = path.join(project, '.aiwg', 'ux', slug);
    fs.mkdirSync(run, { recursive: true });
    for (const [name, contents] of Object.entries(records)) fs.writeFileSync(path.join(run, name), contents);
  }
  if (unavailableRoot) fs.writeFileSync(path.join(project, '.aiwg-location'), path.join(base, 'unavailable'));
  const result = spawnSync(process.execPath, [path.join(root, command![1]), slug], {
    cwd: project, encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, HOME: home, USERPROFILE: home, AIWG_CONFIG: config,
      AIWG_ARTIFACTS_PATH: '', AIWG_ROOT: root },
  });
  expect(result.error).toBeUndefined();
  return { result, project };
}

const fixture = () => JSON.parse(fs.readFileSync(path.join(root,
  'test/fixtures/ux-complete/complete.json'), 'utf8')) as Record<string, string>;

describe('UX user guide article accuracy', () => {
  it('registers the collected article and keeps source and plugin copies identical', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'docs/_manifest.json'), 'utf8'));
    expect(manifest.sections).toContainEqual(expect.objectContaining({
      id: 'frameworks/ux-complete/user-guide', file: 'frameworks/ux-complete/user-guide.md',
    }));
    const sources = JSON.parse(fs.readFileSync(path.join(root, 'docs/docs-sources.json'), 'utf8'));
    expect(sources.find((item: { name: string }) => item.name === 'ux-complete').files).toContain('user-guide.md');
    for (const bundle of ['frameworks', 'plugins']) {
      expect(fs.readFileSync(path.join(root, `agentic/code/${bundle}/ux-complete/docs/user-guide.md`), 'utf8')).toBe(guide);
    }
    expect(guide.split('\n').length).toBeLessThan(300);
    expect(guide.indexOf('```text')).toBeLessThan(guide.indexOf('```bash'));
    expect(guide).not.toContain('.aiwg/');
  });

  it('uses the shipped artifact type for each show command, including browser-driver', () => {
    const bundles = ['frameworks/ux-complete', 'frameworks/sdlc-complete',
      'addons/browser-control', 'addons/aiwg-utils'];
    const suffix = (type: string, name: string) => type === 'skill'
      ? `skills/${name}/SKILL.md` : `${type}s/${name}.md`;
    const commands = [...guide.matchAll(/^aiwg show (skill|agent|rule|template) ([a-z0-9-]+)/gm)];
    expect(commands.length).toBeGreaterThan(0);
    for (const [, type, name] of commands) {
      expect(bundles.some(bundle => fs.existsSync(path.join(root, 'agentic/code', bundle,
        suffix(type, name)))), `${type} ${name} must resolve to shipped source`).toBe(true);
    }
  });

  it('runs the guide command from the project cwd and completes synthetic accepted records', () => {
    const { result, project } = runGuide(fixture());
    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.complete).toBe(true);
    expect(output.indexPath).toBe(path.join(project, '.aiwg/ux/settings-redesign/index.md'));
  });

  it('writes an incomplete index for a fresh project without inventing gates or evidence', () => {
    const { result } = runGuide();
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ complete: false });
    expect(JSON.parse(result.stdout).gaps.join('\n')).toContain('00-brief.md');
  });

  it('keeps the handoff incomplete when live evidence or a human answer is missing', () => {
    const records = fixture();
    records['06-verify.md'] = records['06-verify.md'].replace('Evidence gaps: none', 'Evidence gaps: browser driver unavailable');
    records['07-handoff.md'] = records['07-handoff.md'].replace('Decision: approved', 'Decision: pending');
    const { result } = runGuide(records);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).complete).toBe(false);
    expect(JSON.parse(result.stdout).gaps.join('\n')).toMatch(/Gate C/);
    expect(JSON.parse(result.stdout).gaps.join('\n')).toMatch(/Evidence gaps/);
  });

  it('returns the documented routing error for an unavailable external artifact root', () => {
    const { result, project } = runGuide(undefined, true);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/external.*unavailable/i);
    expect(fs.existsSync(path.join(project, '.aiwg'))).toBe(false);
  });
});
