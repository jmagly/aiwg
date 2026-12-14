// Regression matrix for decoded descriptions across provider deployment surfaces (#4992).
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { parseYamlMetadata, replaceYamlField, splitFrontmatter } from '../../../src/utils/frontmatter.mjs';
import { mutateFrontmatter, getAdapter } from '../../../src/smiths/skillsmith/namespace-adapter.js';
import { parseFrontmatter as parsePortable } from '../../../src/plugin/skill-command-frontmatter.js';
import { generateCommandContent, translateSingleSkill } from '../../../src/plugin/skill-command-translator.js';
import { generateFrontmatter } from '../../../src/smiths/commandsmith/templates.js';
import { AgentPackager } from '../../../src/agents/agent-packager.js';
import { skillToCommandContent } from '../../../tools/agents/deploy-command-mirrors.mjs';
import { generateSkill } from '../../../src/smiths/skillsmith/generator.js';

const cases = [
  ['folded', '>\n  First line,\n  continued: café 🐈.'],
  ['folded-strip', '>-\n  First line,\n  continued: café 🐈.'],
  ['folded-keep', '>+\n  First line,\n  continued: café 🐈.\n\n'],
  ['literal', '|\n  First line,\n  continued: café 🐈.'],
  ['literal-strip', '|-\n  First line,\n  continued: café 🐈.'],
  ['literal-keep', '|+\n  First line,\n  continued: café 🐈.\n\n'],
  ['explicit-indent', '>2-\n  First line,\n  continued: café 🐈.'],
  ['plain', 'First line, continued with café 🐈.'],
  ['plain-multiline', 'First line,\n  continued with café 🐈.'],
  ['single-quoted', "'Use ''quoted'' text: café 🐈.'"],
  ['double-quoted', '"Use when asked \\"can I sell this,\\" or similar: café 🐈."'],
  ['backslashes', '"Read C:\\\\skills\\\\demo: café 🐈."'],
  ['quoted-newlines', '"First line\\nSecond line\\tend"'],
  ['literal-quotes', "'\"Quoted description\"'"],
] as const;
const roots: string[] = [];
function temp() { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-description-')); roots.push(root); return root; }
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function skillContent(scalar: string, eol: string) {
  return `---\nname: demo-skill\nnamespace: aiwg\ndescription: ${scalar}\nplatforms: [all]\nmodel: sonnet\ntools: Read, Bash\n---\n\n# Demo\n\nInstructions.\n`.replace(/\n/g, eol);
}
function description(content: string) {
  const { frontmatter } = splitFrontmatter(content);
  expect(frontmatter).not.toBeNull();
  return parse(`${frontmatter}\n`).description; // Strict: output must be valid YAML.
}
let codexSkill: any;
let base: any;
const providers = new Map<string, any>();
beforeAll(async () => {
  codexSkill = await import('../../../tools/skills/codex-skill-transform.mjs');
  base = await import('../../../tools/agents/providers/base-skill-copy.mjs');
  for (const name of ['antigravity', 'claude', 'codex', 'copilot', 'cursor', 'deepseek-harness',
    'devin-transforms', 'factory', 'generic', 'grokbot', 'grok-build', 'hermes', 'muse', 'omp', 'opencode',
    'openclaw', 'openhuman', 'pi', 'warp']) {
    providers.set(name, await import(`../../../tools/agents/providers/${name}.mjs`));
  }
});

for (const [label, scalar] of cases) {
  for (const [lineEndings, eol] of [['LF', '\n'], ['CRLF', '\r\n']]) {
    describe(`${label} (${lineEndings})`, () => {
      const content = skillContent(scalar, eol);
      const expected = description(content);
      it('round trips Codex SKILL.md and picker metadata without double escaping', () => {
        const dir = temp();
        fs.writeFileSync(path.join(dir, 'SKILL.md'), content);
        const output = codexSkill.transformToCodexSkill(dir);
        expect(output.description).toBe(expected);
        expect(description(output.content)).toBe(expected);
        expect(parse(output.metadataContent).interface.short_description).toBe(expected);
        expect(output.content).toContain('Instructions.');
      });
      for (const [name, surfaces] of [
        ['antigravity', ['transformAgent']], ['claude', ['transformAgent', 'transformCommand']],
        ['copilot', ['transformAgent', 'transformCommand', 'transformRule']],
        ['cursor', ['transformAgent', 'transformCommand', 'transformRule']],
        ['deepseek-harness', ['transformAgent', 'transformCommand']],
        ['devin-transforms', ['transformAgent', 'transformCommandToSkill', 'transformRule']],
        ['factory', ['transformAgent', 'transformCommand']], ['generic', ['transformAgent', 'transformCommand']],
        ['grokbot', ['transformAgent', 'transformCommand']], ['hermes', ['transformAgent', 'transformCommand']],
        ['muse', ['transformAgent', 'transformCommand']], ['omp', ['transformAgent', 'transformCommand', 'transformRule']],
        ['opencode', ['transformAgent', 'transformCommand']], ['openclaw', ['transformAgent', 'transformCommand']],
        ['openhuman', ['transformAgent', 'transformCommand']], ['pi', ['transformAgent', 'transformCommand']],
        ['warp', ['transformAgent', 'transformCommand']],
      ] as const) {
        for (const surface of surfaces) it(`${name}.${surface} preserves the decoded value`, () => {
          expect(description(providers.get(name)[surface]('demo.md', content, { quiet: true }))).toBe(expected);
        });
      }
      it('Grok agent compilation preserves the decoded value', () => {
        expect(description(providers.get('grok-build').compileGrokAgent('demo.md', content, {}))).toBe(expected);
      });
      it('agent packager projections preserve the decoded value', () => {
        const packager = new AgentPackager();
        const agent = { metadata: { name: 'demo-skill', description: expected },
          content: 'Instructions.', fileName: 'demo.md', filePath: 'demo.md' };
        for (const output of [packager.convertToClaudeFormat(agent), packager.convertToCodexFormat(agent),
          packager.convertToGenericFormat(agent), packager.convertToAntigravityFormat(agent)]) {
          expect(description(output)).toBe(expected);
        }
      });
      it('Codex agent TOML preserves the decoded value', () => {
        const output = providers.get('codex').transformAgent('demo.md', content, {});
        expect(JSON.parse(output.match(/^description = (.*)$/m)[1])).toBe(expected);
      });
      it('skill-only projections preserve descriptions', () => {
        expect(description(providers.get('factory').transformSkillFrontmatter(content, {}))).toBe(expected);
        expect(description(providers.get('hermes').transformHermesSkillContent(content))).toBe(expected);
        expect(description(providers.get('openhuman').transformSkillFrontmatter(content))).toBe(expected);
      });
      it('skill to command translation preserves descriptions for every command provider', () => {
        for (const provider of ['factory', 'opencode', 'warp', 'copilot', 'codex', 'openclaw']) {
          expect(description(translateSingleSkill('demo-skill', content, provider)!)).toBe(expected);
        }
      });
      it('namespace mutations use the decoded scalar and keep the next field', () => {
        const adapter = { ...getAdapter('factory'), maxNameLength: 100, maxDescriptionLength: 500,
          appendToDescription: '(AIWG)' };
        const output = mutateFrontmatter(content, adapter, 'aiwg');
        expect(description(output)).toBe(`${expected} (AIWG)`);
        expect(parseYamlMetadata(splitFrontmatter(output).frontmatter!).platforms).toEqual(['all']);
        expect(mutateFrontmatter(output, adapter, 'aiwg')).toBe(output);
      });
      it('smith generators quote descriptions from decoded values', async () => {
        expect(description(generateFrontmatter('demo-skill', expected))).toBe(expected);
        const generated = await generateSkill({ name: 'demo-skill', description: expected,
          projectPath: temp(), platform: 'claude', dryRun: true });
        expect(description(generated.content)).toBe(expected);
      });
    });
  }
}

it.each(['>', '|', '"Use \\"can I sell this,\\" or similar."'])(
  'ordinary Codex deploy repairs an unchanged legacy copy (%s)', (scalar) => {
    const root = temp();
    const source = path.join(root, 'bundle', 'skills', 'demo-skill');
    const target = path.join(root, 'project', '.agents', 'skills');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, 'SKILL.md'), skillContent(
      scalar === '>' || scalar === '|' ? `${scalar}\n  Full description\n  continued here.` : scalar, '\n'));
    const damaged = `---\nname: "demo-skill"\ndescription: ${JSON.stringify(scalar)}\nplatforms: [codex]\n---\n\n# Demo\n\nInstructions.\n`;
    base.deploySkillDir(source, target, { provider: 'codex', copyMode: true, transformSkillMd: () => damaged });
    const deploy = () => spawnSync(process.execPath, ['tools/skills/deploy-skills-codex.mjs',
      '--source', path.dirname(path.dirname(source)), '--target', target, '--copy-all'],
    { timeout: 60_000, cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, HOME: path.join(root, 'home') } });
    let result = deploy();
    expect(result.status, result.stderr).toBe(0);
    const deployed = path.join(target, 'demo-skill', 'SKILL.md');
    expect(description(fs.readFileSync(deployed, 'utf8'))).toBe(description(fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8')));
    fs.appendFileSync(deployed, '\nOperator addition.\n');
    const edited = fs.readFileSync(deployed, 'utf8');
    result = deploy();
    expect(result.status, result.stderr).toBe(0);
    expect(fs.readFileSync(deployed, 'utf8')).toBe(edited);
  },
);


it('shared frontmatter serialization keeps collections and special strings valid', async () => {
  const { stringifyFrontmatter } = await import('../../../tools/agents/providers/base-frontmatter.mjs');
  const metadata = { name: 'demo', description: 'Use \"quotes\": café 🐈.\nNext line.',
    tools: ['Read', 'Bash'], metadata: { category: 'demo' } };
  expect(parseYamlMetadata(splitFrontmatter(stringifyFrontmatter(metadata, 'Instructions.')).frontmatter!))
    .toEqual(metadata);
});

it.each(['>+', '|+'])('keeps chomping when descriptions are the last field (%s)', async (indicator) => {
  const content = `---\nname: demo-skill\nplatforms: [all]\nmetadata:\n  hermes:\n    tags: [demo]\ntriggers: [demo]\ndescription: ${indicator}\n  First line.\n  Last line.\n\n\n---\n\nInstructions.\n`;
  const expected = description(content);
  for (const [name, surfaces] of [
    ['factory', ['transformSkillFrontmatter']], ['hermes', ['transformHermesSkillContent']],
    ['openhuman', ['transformSkillFrontmatter']], ['omp', ['transformAgent', 'transformCommand', 'transformRule']],
    ['grok-build', ['compileGrokAgent']], ['cursor', ['transformRule']],
  ] as const) for (const surface of surfaces) {
    const output = surface === 'transformSkillFrontmatter' || surface === 'transformHermesSkillContent'
      ? providers.get(name)[surface](content, {}) : providers.get(name)[surface]('demo.md', content, {quiet: true});
    expect(description(output), `${name}.${surface}`).toBe(expected);
  }
  const { injectPlatformInContent, stripPlatformsFromContent, stripTriggersFromContent } =
    await import('../../../tools/agents/providers/base-models-platforms.mjs');
  for (const output of [injectPlatformInContent(content, 'codex'), stripPlatformsFromContent(content), stripTriggersFromContent(content)]) {
    expect(description(output)).toBe(expected);
  }
});

it('platform injection preserves a block description that is the first field', async () => {
  const content = '---\ndescription: >-\n  First line.\n  Last line.\nname: demo-skill\n---\nInstructions.';
  const { injectPlatformInContent } = await import('../../../tools/agents/providers/base-models-platforms.mjs');
  expect(description(injectPlatformInContent(content, 'codex'))).toBe(description(content));
});

describe('hand-written frontmatter that YAML rejects', () => {
  const invalid = ['Use when: the user asks', '[beta] do it: now', '@mention helper', '"quoted" then more', '`code` first'];
  it.each(invalid)('keeps %s as the author wrote it in commands', text => {
    const dir = path.join(temp(), 'demo-skill'); fs.mkdirSync(dir);
    const content = skillContent(text, '\n');
    fs.writeFileSync(path.join(dir, 'SKILL.md'), content);
    expect(() => parse(splitFrontmatter(content).frontmatter!)).toThrow();
    expect(description(skillToCommandContent(dir))).toBe(text);
    // These accepted such commands before they read YAML; they must keep doing so.
    for (const name of ['copilot', 'factory', 'opencode', 'pi', 'devin-transforms']) {
      expect(() => providers.get(name).transformCommand('demo.md', content, { quiet: true }), name).not.toThrow();
    }
  });
  it('recovers one bad field without damaging the others', () => {
    expect(parseYamlMetadata('name: demo\ndescription: Use when: asked\n  or: told\nkernel: true\ntools:\n  - Read\nargument-hint: [a] [b]'))
      .toEqual({ name: 'demo', description: 'Use when: asked or: told', kernel: true, tools: ['Read'], 'argument-hint': '[a] [b]' });
  });
  it('replaces a description beside another bad field', () => {
    const raw = 'description: >-\n  old\n  text\nargument-hint: [a] [b]';
    expect(replaceYamlField(raw, 'description', 'new: text')).toBe('description: "new: text"\nargument-hint: [a] [b]');
    expect(replaceYamlField('argument-hint: [a] [b]', 'description', 'new')).toBe('argument-hint: [a] [b]\ndescription: new');
  });
});

it.each([['"[--all] [--force]"', '[--all] [--force]'], ['[file]', '[file]'], ['<a> | <b>', '<a> | <b>']])(
  'keeps the command hint %s as text', (source, expected) => {
    const result = generateCommandContent('demo', parsePortable(`---\ndescription: Demo\ncommandHint:\n  argumentHint: ${source}\n---\nBody`).frontmatter, 'Body');
    expect(parse(splitFrontmatter(result).frontmatter!)['argument-hint']).toBe(expected);
  });
