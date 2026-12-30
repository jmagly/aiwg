// Project skill deployment must recover descriptive prose or report an actionable failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { normalizeSkillFrontmatter } from '../../../src/utils/skill-frontmatter.mjs';
import { splitFrontmatter } from '../../../src/utils/frontmatter.mjs';
import { canDeploySkill } from '../../../src/providers/skill-ownership.mjs';
import { skillMatchesProvider } from '../../../tools/agents/providers/base-models-platforms.mjs';

const repo = path.resolve(import.meta.dirname, '../../..');
const description = 'Use when: things break: badly';
const header = extra => `---\nname: bad\ndescription: ${description}\n${extra}---\n# Bad\n`;
let root, project, bundle, home;
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
};
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-skill-header-'));
  project = path.join(root, 'project');
  bundle = path.join(project, '.aiwg/addons/local');
  home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  write(path.join(bundle, 'manifest.json'), JSON.stringify({
    id: 'local', type: 'addon', manifestVersion: '1', name: 'Local', version: '1.0.0',
    description: 'Local skills', keywords: ['local'], platforms: { claude: 'full', codex: 'full' },
    deployment: { pathTemplate: '.{platform}/skills/{id}.md' },
    addonConfig: { entry: { skills: 'skills' } }, skills: ['good', 'bad'],
  }));
  write(path.join(bundle, 'skills/good/SKILL.md'), '---\nname: good\ndescription: Good skill\n---\n# Good\n');
  write(path.join(bundle, 'skills/bad/SKILL.md'), header(''));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});
function use(provider, flags = [], target = 'local') {
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'), AIWG_ROOT: repo, AIWG_RESOLVE_IMPL_FROM: 'dist' };
  for (const key of ['AIWG_ARTIFACTS_PATH', 'AIWG_PROJECT_ARTIFACTS_PATH', 'AIWG_PROJECT_AIWG_DIR', 'AIWG_PROJECT_LOCAL_PATHS']) delete env[key];
  const result = spawnSync(process.execPath, [path.join(repo, 'bin/aiwg.mjs'), 'use', target, '--provider', provider, ...flags],
    // A full framework deploy measures 65-110 s on an idle host and ran past 240 s on a loaded CI shard (#5063).
    { cwd: project, env, encoding: 'utf8', timeout: target === 'local' ? 60_000 : 420_000 });
  return { status: result.status, output: result.stdout + result.stderr };
}
function deployed(provider, name) {
  const base = provider === 'codex' ? '.agents/skills' : '.claude/skills';
  return path.join(project, base, name, 'SKILL.md');
}

describe('project local skill headers (#5009)', () => {
  it('finishes the framework deployment but reports a broken project skill', () => {
    write(path.join(bundle, 'skills/bad/SKILL.md'), '---\nname: bad\ndescription: [broken\n---\n# Bad\n');
    const result = use('codex', [], 'sdlc');
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('AIWG deployment needs attention');
    expect(result.output).toContain('bad/SKILL.md');
    expect(result.output).not.toContain('AIWG ready');
    for (const file of ['AGENTS.md', 'AIWG.md', 'WORKSPACE.md']) expect(fs.existsSync(path.join(project, file)), file).toBe(true);
    const preview = use('codex', ['--dry-run'], 'sdlc');
    expect(preview.output).toContain('bad/SKILL.md');
  }, 900_000);
  for (const provider of ['codex', 'claude']) {
    for (const flags of [[], ['--copy']]) {
      const mode = flags.length ? 'copy' : 'default';
      it(`${provider} ${mode}: recovers both skills and repeats after a source fix`, () => {
        const result = use(provider, flags);
        expect(result.status, result.output).toBe(0);
        if (flags.length) {
          for (const name of ['good', 'bad']) expect(fs.existsSync(deployed(provider, name)), result.output).toBe(true);
          const data = parse(splitFrontmatter(fs.readFileSync(deployed(provider, 'bad'), 'utf8')).frontmatter);
          expect(data.name).toBe('bad');
          expect(data.description).toBe(description);
        } else {
          expect(result.output).toContain('Indexed local');
          for (const name of ['good', 'bad']) expect(fs.existsSync(deployed(provider, name))).toBe(false);
        }
        expect(fs.readFileSync(path.join(bundle, 'skills/bad/SKILL.md'), 'utf8')).toBe(header(''));
        write(path.join(bundle, 'skills/bad/SKILL.md'), '---\nname: bad\ndescription: "Fixed: description"\n---\n# Fixed\n');
        const fixed = use(provider, flags);
        expect(fixed.status, fixed.output).toBe(0);
        if (flags.length) expect(fs.readFileSync(deployed(provider, 'bad'), 'utf8')).toContain('Fixed: description');
        else expect(fixed.output).toContain('Indexed local');
      }, 120000);
      it(`${provider} ${mode}: names unrecoverable headers, fails, and succeeds after repair`, () => {
        write(path.join(bundle, 'skills/bad/SKILL.md'), '---\nname: bad\ndescription: [broken\n---\n# Bad\n');
        const result = use(provider, flags);
        expect(result.status, result.output).not.toBe(0);
        expect(result.output).toContain('bad/SKILL.md');
        expect(result.output).toContain('quote the value');
        expect(result.output).not.toContain('AIWG ready');
        expect(fs.existsSync(deployed(provider, 'bad'))).toBe(false);
        write(path.join(bundle, 'skills/bad/SKILL.md'), '---\nname: bad\ndescription: Fixed skill\n---\n# Fixed\n');
        const fixed = use(provider, flags);
        expect(fixed.status, fixed.output).toBe(0);
        for (const name of ['good', 'bad']) expect(fs.existsSync(deployed(provider, name))).toBe(flags.length > 0);
      }, 120000);
      it(`${provider} ${mode}: validates dry runs without writing provider files`, () => {
        const result = use(provider, [...flags, '--dry-run']);
        expect(result.status, result.output).toBe(0);
        expect(fs.existsSync(deployed(provider, 'bad'))).toBe(false);
        write(path.join(bundle, 'skills/bad/SKILL.md'), header('allowed-tools: [Read\n'));
        const failed = use(provider, [...flags, '--dry-run']);
        expect(failed.status, failed.output).not.toBe(0);
        expect(failed.output).toContain('bad/SKILL.md');
        expect(failed.output).not.toContain('AIWG ready');
        expect(fs.existsSync(deployed(provider, 'good'))).toBe(false);
      }, 120000);
    }
  }
});

it.each([
  'allowed-tools: [Read\n', 'tools: [Read\n', 'permissions: {allow: [Read}\n',
  'commandHint:\n  allowedTools: [Read\n', 'platforms: [codex\n',
  'description: Second description\n', '"allowed-tools": [Read\n',
])('never recovers or drops an unsafe field: %s', extra => {
  expect(() => normalizeSkillFrontmatter(header(extra), 'custom/SKILL.md')).toThrow(/custom\/SKILL.md: invalid skill header/);
});
it.each(['', 'description: ', 'name: bad\ndescription: null'])('rejects missing recovered fields: %s', fields => {
  const input = `---\n${fields}\nother: Use when: invalid\n---\nBody`;
  expect(() => normalizeSkillFrontmatter(input, 'missing/SKILL.md')).toThrow('missing/SKILL.md');
});
it('preserves valid permissions and unknown fields while repairing prose', () => {
  const extra = 'allowed-tools: [Read, Grep]\ndisable-model-invocation: true\ncommandHint:\n  allowedTools: [Read]\ncustom:\n  nested: 42\n';
  const normalized = normalizeSkillFrontmatter(header(extra));
  expect(normalized).toContain(extra);
  expect(parse(splitFrontmatter(normalized).frontmatter)).toMatchObject({
    description, 'allowed-tools': ['Read', 'Grep'], 'disable-model-invocation': true,
    commandHint: { allowedTools: ['Read'] }, custom: { nested: 42 },
  });
});
it('preserves provider restrictions while recovering prose', () => {
  const input = header('platforms: [codex]\n');
  expect(skillMatchesProvider(input, 'codex', 'local/SKILL.md')).toBe(true);
  expect(skillMatchesProvider(input, 'claude', 'local/SKILL.md')).toBe(false);
});
it('preserves trailing block-scalar whitespace in tool restrictions', () => {
  const extra = 'allowed-tools: |+\n  Read\n\n\n';
  const normalized = normalizeSkillFrontmatter(header(extra));
  expect(normalized).toContain(extra);
  expect(parse(splitFrontmatter(normalized).frontmatter)['allowed-tools']).toBe('Read\n\n');
});
it('names an unclosed header', () => {
  expect(() => normalizeSkillFrontmatter('---\nname: broken\n', 'local/SKILL.md'))
    .toThrow('local/SKILL.md: invalid skill header: missing closing ---');
});
it('does not absorb an indented tool field into recovered description text', () => {
  expect(() => normalizeSkillFrontmatter(header('  allowed-tools: [Read]\n'))).toThrow('cannot safely recover description');
});
it.each(['description: Use when: broken', 'name: Use when: broken'])('requires both recovered fields: %s', field => {
  expect(() => normalizeSkillFrontmatter(`---\n${field}\n---\nBody`, 'missing/SKILL.md'))
    .toThrow(/cannot recover non-empty (name|description)/);
});
it('recovers a plain name and keeps replacement metacharacters literal', () => {
  const input = '---\nname: Local: skill\ndescription: Use when: $& costs $1\n---\nBody\n';
  expect(parse(splitFrontmatter(normalizeSkillFrontmatter(input)).frontmatter)).toEqual({
    name: 'Local: skill', description: 'Use when: $& costs $1',
  });
});
it('preserves valid input and repairs CRLF prose with its body intact', () => {
  const valid = '---\nname: good\ndescription: "Use when: needed"\n---\nBody\n';
  expect(normalizeSkillFrontmatter(valid)).toBe(valid);
  const input = header('').replaceAll('\n', '\r\n');
  const normalized = normalizeSkillFrontmatter(input);
  expect(parse(splitFrontmatter(normalized).frontmatter).description).toBe(description);
  expect(splitFrontmatter(normalized).body).toBe('# Bad\r\n');
});
it.each([['LF', '\n'], ['CRLF', '\r\n']])('preserves comments after repaired prose with %s line endings', (_label, eol) => {
  const lines = ['---', 'name: demo', 'description: Use when: testing',
    '# Retain this comment', '  # Retain this indented comment', 'allowed-tools: [Read]', '---', 'Body'];
  const normalized = normalizeSkillFrontmatter(lines.join(eol));
  lines[2] = 'description: "Use when: testing"';
  expect(normalized).toBe(lines.join(eol));
  expect(parse(splitFrontmatter(normalized).frontmatter).description).toBe('Use when: testing');
});
it('keeps an indented hash line inside a multiline description when repairing the name', () => {
  const input = '---\nname: Local: skill\ndescription: |-\n  First line\n  # Literal text\n---\nBody';
  const normalized = normalizeSkillFrontmatter(input);
  expect(normalized).toBe(input.replace('Local: skill', '"Local: skill"'));
  expect(parse(splitFrontmatter(normalized).frontmatter).description).toBe('First line\n# Literal text');
});
it('reports both previous and incoming owners when taking ownership', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const old = '/project/.aiwg/addons/old/skills/bad';
  const incoming = '/project/.aiwg/addons/new/skills/bad';
  expect(canDeploySkill({ skillSource: old }, incoming, { force: true })).toBe(true);
  expect(warn).toHaveBeenCalledWith(`Skill deploy collision: 'bad' is owned by ${old}; ${incoming} taking ownership`);
});
