// Keep Claude's commands available while preserving project-owned skill names.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deploySkills } from '../../../tools/agents/providers/claude.mjs';
import { deploySkillDir } from '../../../tools/agents/providers/base-skill-copy.mjs';
import { claudeKernelNames, migrateClaudeSkillCopies, resolveClaudeSkillName } from '../../../tools/agents/providers/claude-skill-names.mjs';
import { pruneStaleAiwgSkills } from '../../../tools/agents/providers/base-kernel-skills.mjs';
import { writeStagedSkillContext } from '../../../tools/agents/providers/staged-skill-context.mjs';
import { checkClaudeCatalogNames } from '../../../tools/check-claude-catalog-names.mjs';
import { readClaudeNameInventory } from '../../../tools/agents/providers/claude-builtin-inventory.mjs';

const names = ['config', 'skills', 'install', 'update', 'export', 'checkpoint', 'session', 'feedback'];
const source = (name: string, plugin = false) => path.resolve('agentic/code',
  plugin ? `plugins/${name === 'export' ? 'media-curator' : 'utils'}`
    : name === 'export' ? 'frameworks/media-curator' : 'addons/aiwg-utils', 'skills', name);
let root: string;
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content);
};
const body = (name: string) => `---\nname: ${name}\nkernel: true\n---\nProject skill\n`;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-5011-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

describe('Claude overridable commands (#5011)', () => {
  it.each(names)('aliases AIWG %s from the corpus and packaged plugin, leaving Codex unchanged', name => {
    for (const plugin of [false, true]) {
      const target = path.join(root, String(plugin));
      const dir = source(name, plugin);
      deploySkills([dir], target, { provider: 'claude', copyStandardSkills: true });
      const copied = path.join(target, '.claude/.aiwg/skills', `aiwg-${name}`, 'SKILL.md');
      expect(fs.readFileSync(copied, 'utf8')).toMatch(new RegExp(`^name: aiwg-${name}$`, 'm'));
      expect(fs.existsSync(path.join(target, '.claude/.aiwg/skills', name))).toBe(false);
      deploySkillDir(dir, path.join(target, 'codex'), { provider: 'codex' });
      expect(fs.readFileSync(path.join(target, 'codex', name, 'SKILL.md'), 'utf8'))
        .toMatch(new RegExp(`^name: ${name}$`, 'm'));
    }
  });

  it.each(names)('keeps project %s beside the AIWG alias, even with an agentic/code path', name => {
    write(path.join(root, 'package.json'), JSON.stringify({ name: 'user-project' }));
    write(path.join(root, 'tools/agents/providers/claude.mjs'), 'export {};\n');
    const dir = path.join(root, 'agentic/code/addons/aiwg-utils/skills', name);
    write(path.join(dir, 'SKILL.md'), body(name));
    expect(resolveClaudeSkillName(dir)).toBe(name);
    // Mixed input batches cannot rely on a batch-level deploySource flag.
    deploySkills([source(name), dir], root, { provider: 'claude', copyStandardSkills: true });
    expect(fs.readFileSync(path.join(root, '.claude/skills', name, 'SKILL.md'), 'utf8')).toContain('Project skill');
    expect(fs.existsSync(path.join(root, '.claude/.aiwg/skills', `aiwg-${name}`, 'SKILL.md'))).toBe(true);
    deploySkills([dir], root, { provider: 'claude', deploySource: 'project-local', force: true });
    expect(fs.existsSync(path.join(root, '.claude/skills', `aiwg-${name}`))).toBe(false);
  });

  it('recovers logical identities before resolving names from staged input', () => {
    const stage = path.join(root, 'stage'), project = path.join(stage, 'project');
    const copied = path.join(stage, 'input/config');
    const local = path.join(stage, 'local/config');
    write(path.join(copied, 'SKILL.md'), body('config'));
    write(path.join(local, 'SKILL.md'), body('config'));
    const originalLocal = path.join(root, 'project/agentic/code/addons/custom/skills/config');
    write(path.join(originalLocal, 'SKILL.md'), body('config'));
    writeStagedSkillContext(stage, { mappings: [], sourceMappings: [
      { from: source('config'), to: copied }, { from: originalLocal, to: local },
    ], stage: project, target: path.join(root, 'project'), deploySource: 'bundled' });
    deploySkills([copied, local], project, { provider: 'claude', copyStandardSkills: true });
    expect(fs.existsSync(path.join(project, '.claude/skills/aiwg-config/SKILL.md'))).toBe(true);
    expect(fs.readFileSync(path.join(project, '.claude/skills/config/SKILL.md'), 'utf8')).toContain('Project skill');
  });

  it('recognizes a linked package installation and rejects a source symlink to a project', () => {
    const installed = path.join(root, 'node_modules/@aiwg/cli');
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.symlinkSync(path.resolve('.'), installed, 'dir');
    for (const name of names) {
      const linked = path.join(installed, path.relative(path.resolve('.'), source(name)));
      expect(resolveClaudeSkillName(linked)).toBe(`aiwg-${name}`);
    }
    const local = path.join(root, 'local/skills/config');
    write(path.join(local, 'SKILL.md'), body('config'));
    const link = path.join(root, 'linked/config');
    fs.mkdirSync(path.dirname(link)); fs.symlinkSync(local, link, 'dir');
    expect(resolveClaudeSkillName(link)).toBe('config');
  });

  it('resolves all eight aliases from a relocated installed package', () => {
    const installed = path.join(root, 'installed');
    fs.mkdirSync(installed);
    fs.cpSync(path.resolve('tools'), path.join(installed, 'tools'), { recursive: true });
    fs.copyFileSync(path.resolve('package.json'), path.join(installed, 'package.json'));
    for (const name of ['node_modules', 'dist']) fs.symlinkSync(path.resolve(name), path.join(installed, name), 'dir');
    const dirs = names.map(name => {
      const dir = path.join(installed, path.relative(path.resolve('.'), source(name)));
      fs.cpSync(source(name), dir, { recursive: true });
      return dir;
    });
    const result = execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { resolveClaudeSkillName } from ${JSON.stringify(path.join(installed, 'tools/agents/providers/claude-skill-names.mjs'))};
       console.log(JSON.stringify(${JSON.stringify(dirs)}.map(dir => resolveClaudeSkillName(dir))));`],
    { encoding: 'utf8', timeout: 30_000 });
    expect(JSON.parse(result)).toEqual(names.map(name => `aiwg-${name}`));
  });

  for (const scope of ['project', 'user']) {
    for (const tier of ['.claude/skills', '.claude/.aiwg/skills']) {
      it.each(['unchanged', 'edited', 'unmanaged', 'marker-only', 'receipt-only', 'foreign', 'lookalike', 'resource'])
      (`migrates only unchanged receipts (${scope}, ${tier}, %s)`, state => {
        const target = path.join(root, scope), skills = path.join(target, tier);
        const dir = source('config'), old = path.join(skills, 'config');
        if (state === 'unmanaged') write(path.join(old, 'SKILL.md'), body('config'));
        else {
          deploySkillDir(dir, skills, { provider: 'claude' });
          if (state === 'edited') fs.appendFileSync(path.join(old, 'SKILL.md'), '\nOperator edit\n');
          if (state === 'resource') write(path.join(old, 'local.txt'), 'Unrecorded resource');
          if (state === 'marker-only') fs.unlinkSync(path.join(old, '.aiwg-manifest.json'));
          if (state === 'receipt-only') fs.unlinkSync(path.join(old, '.aiwg-managed'));
          if (state === 'foreign' || state === 'lookalike') {
            const file = path.join(old, '.aiwg-manifest.json');
            const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
            receipt.skillSource = path.join(root, 'agentic/code/addons/aiwg-utils/skills/config');
            write(path.join(receipt.skillSource, 'SKILL.md'), body('config'));
            if (state === 'foreign') receipt.managed['SKILL.md'].source = 'project-local';
            write(file, JSON.stringify(receipt));
          }
        }
        const original = fs.readFileSync(path.join(old, 'SKILL.md'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        deploySkills([dir], target, { provider: 'claude', copyStandardSkills: true });
        deploySkills([dir], target, { provider: 'claude', copyStandardSkills: true });
        expect(fs.existsSync(old)).toBe(state !== 'unchanged');
        if (state !== 'unchanged') {
          expect(fs.readFileSync(path.join(old, 'SKILL.md'))).toEqual(original);
          // A folder AIWG never made is the user's own skill: keep it without a notice.
          expect(warn.mock.calls.length > 0).toBe(state !== 'unmanaged');
        }
        expect(fs.readFileSync(path.join(target, '.claude/.aiwg/skills/aiwg-config/SKILL.md'), 'utf8'))
          .toMatch(/^name: aiwg-config$/m);
      });
    }
    it(`leaves ${scope} copies untouched on dry run`, () => {
      const target = path.join(root, scope), skills = path.join(target, '.claude/.aiwg/skills');
      deploySkillDir(source('config'), skills, { provider: 'claude' });
      const before = fs.readdirSync(target, { recursive: true }).map(String).sort();
      const original = fs.readFileSync(path.join(skills, 'config/SKILL.md'));
      deploySkills([source('config')], target, { provider: 'claude', copyStandardSkills: true, dryRun: true });
      expect(fs.readdirSync(target, { recursive: true }).map(String).sort()).toEqual(before);
      expect(fs.readFileSync(path.join(skills, 'config/SKILL.md'))).toEqual(original);
    });
  }

  it('reports every renamed corpus command in the offline catalog check', () => {
    const entries = names.map(name => ({ kind: 'skill', source: source(name), file: path.join(source(name), 'SKILL.md') }));
    const inventory = readClaudeNameInventory(path.resolve('test/fixtures/providers/claude/builtin-names.json'));
    const result = checkClaudeCatalogNames(entries, inventory);
    expect(result.exitCode).toBe(0);
    for (const name of names) expect(result.collisions.overridableLocalCommands)
      .toContainEqual(expect.objectContaining({ name, handling: `renamed to aiwg-${name}` }));
  });

  it.each([false, true])('finalizes a receipt-backed HOME copy only when unchanged (edited=%s)', edited => {
    const skills = path.join(root, 'home/.claude/skills');
    deploySkillDir(source('config'), skills, { provider: 'claude' });
    const old = path.join(skills, 'config/SKILL.md');
    if (edited) fs.appendFileSync(old, '\nOperator edit\n');
    const bytes = fs.readFileSync(old);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    migrateClaudeSkillCopies(skills);
    expect(fs.existsSync(old)).toBe(edited);
    if (edited) { expect(fs.readFileSync(old)).toEqual(bytes); expect(warn).toHaveBeenCalled(); }
    else expect(fs.readFileSync(path.join(skills, 'aiwg-config/SKILL.md'), 'utf8')).toMatch(/^name: aiwg-config$/m);
  });

  it("does not mention a user's own skill in HOME, and keeps it", () => {
    const skills = path.join(root, 'home/.claude/skills'), own = path.join(skills, 'config/SKILL.md');
    write(own, body('config'));
    const bytes = fs.readFileSync(own);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    migrateClaudeSkillCopies(skills);
    expect(fs.readFileSync(own)).toEqual(bytes);
    expect(fs.existsSync(path.join(skills, 'aiwg-config'))).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['edited', 'marker-only', 'unmanaged'])('index-only cleanup preserves a legacy %s copy', state => {
    const skills = path.join(root, '.claude/skills'), old = path.join(skills, 'config');
    if (state === 'edited') {
      deploySkillDir(source('config'), skills, { provider: 'claude' });
      fs.appendFileSync(path.join(old, 'SKILL.md'), '\nOperator edit\n');
    } else {
      write(path.join(old, 'SKILL.md'), '---\nname: config\nnamespace: aiwg\n---\nOperator skill\n');
      if (state === 'marker-only') write(path.join(old, '.aiwg-managed'), 'aiwg\n');
    }
    const bytes = fs.readFileSync(path.join(old, 'SKILL.md'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    deploySkills([source('config')], root, { provider: 'claude' });
    pruneStaleAiwgSkills(skills, claudeKernelNames([]), {});
    expect(fs.readFileSync(path.join(old, 'SKILL.md'))).toEqual(bytes);
    expect(warn).toHaveBeenCalled();
  });

  for (const tier of ['.claude/skills', '.claude/.aiwg/skills']) {
    it.each(['unmanaged', 'marker-only', 'foreign', 'unverifiable'])('preserves an existing %s alias destination in ' + tier, state => {
      const next = path.join(root, tier, 'aiwg-config');
      write(path.join(next, 'SKILL.md'), body('aiwg-config'));
      if (state !== 'unmanaged') write(path.join(next, '.aiwg-managed'), 'aiwg\n');
      if (state === 'foreign') {
        const local = path.join(root, 'local/skills/aiwg-config');
        write(path.join(local, 'SKILL.md'), body('aiwg-config'));
        deploySkillDir(local, path.dirname(next), { provider: 'claude', deploySource: 'project-local' });
      }
      if (state === 'unverifiable') write(path.join(next, '.aiwg-manifest.json'), JSON.stringify({
        skillSource: source('config'), managed: { 'SKILL.md': { source: 'bundled', frameworkSlug: 'aiwg-utils' } },
      }));
      if (state === 'marker-only') deploySkillDir(source('config'), path.dirname(next), { provider: 'claude' });
      const before = fs.readFileSync(path.join(next, 'SKILL.md'));
      const entries = fs.readdirSync(next, { recursive: true });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(() => deploySkills([source('config')], root, { provider: 'claude', copyStandardSkills: true }))
        .toThrow(/alias destination.*matching ownership receipt/);
      expect(fs.readFileSync(path.join(next, 'SKILL.md'))).toEqual(before);
      expect(fs.readdirSync(next, { recursive: true })).toEqual(entries);
      if (state === 'marker-only') expect(fs.existsSync(path.join(path.dirname(next), 'config/SKILL.md'))).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    });
  }

  it('keeps edits to an already renamed, receipt-owned skill', () => {
    const opts = { provider: 'claude', copyStandardSkills: true };
    deploySkills([source('config')], root, opts);
    const file = path.join(root, '.claude/.aiwg/skills/aiwg-config/SKILL.md');
    fs.appendFileSync(file, '\nOperator alias edit\n');
    const before = fs.readFileSync(file);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    deploySkills([source('config')], root, opts);
    expect(fs.readFileSync(file)).toEqual(before);
    expect(warn).toHaveBeenCalled();
  });

  it('migrates a verified receipt from a previous installed package prefix', () => {
    const installed = path.join(root, 'old-install');
    write(path.join(installed, 'package.json'), JSON.stringify({ name: '@aiwg/cli' }));
    write(path.join(installed, 'tools/agents/providers/claude.mjs'), 'export {};\n');
    const previous = path.join(installed, 'agentic/code/addons/aiwg-utils/skills/config');
    fs.cpSync(source('config'), previous, { recursive: true });
    const target = path.join(root, 'project'), skills = path.join(target, '.claude/.aiwg/skills');
    deploySkillDir(previous, skills, { provider: 'claude' });
    expect(resolveClaudeSkillName(previous)).toBe('aiwg-config');
    for (let refresh = 0; refresh < 2; refresh++) deploySkills([source('config')], target,
      { provider: 'claude', copyStandardSkills: true });
    expect(fs.existsSync(path.join(skills, 'config'))).toBe(false);
    expect(fs.readFileSync(path.join(skills, 'aiwg-config/SKILL.md'), 'utf8')).toMatch(/^name: aiwg-config$/m);
  });

  it.each(['unmanaged', 'bundled'])('an index-only deployment never stops for an existing %s alias folder', state => {
    const skills = path.join(root, '.claude/.aiwg/skills'), file = path.join(skills, 'aiwg-config/SKILL.md');
    if (state === 'unmanaged') write(file, body('aiwg-config'));
    else deploySkills([source('config')], root, { provider: 'claude', copyStandardSkills: true });
    const before = fs.readFileSync(file);
    expect(() => deploySkills([source('config')], root, { provider: 'claude', copyStandardSkills: false, copyMode: true })).not.toThrow();
    if (state === 'unmanaged') expect(fs.readFileSync(file)).toEqual(before);
  });

  it.each(['config', 'aiwg-config'])('keeps updating %s after its previous AIWG installation is deleted', deployed => {
    const installed = path.join(root, 'old-node-version');
    write(path.join(installed, 'package.json'), JSON.stringify({ name: 'aiwg' }));
    write(path.join(installed, 'tools/agents/providers/claude.mjs'), 'export {};\n');
    const previous = path.join(installed, 'agentic/code/addons/aiwg-utils/skills/config');
    fs.cpSync(source('config'), previous, { recursive: true });
    const target = path.join(root, 'project'), skills = path.join(target, '.claude/.aiwg/skills');
    const opts = { provider: 'claude', copyStandardSkills: true };
    if (deployed === 'config') deploySkillDir(previous, skills, { provider: 'claude' });
    else deploySkills([previous], target, opts);
    expect(fs.existsSync(path.join(skills, deployed))).toBe(true);
    fs.rmSync(installed, { recursive: true });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let refresh = 0; refresh < 2; refresh++) deploySkills([source('config')], target, opts);
    expect(fs.existsSync(path.join(skills, 'config'))).toBe(false);
    expect(fs.readFileSync(path.join(skills, 'aiwg-config/SKILL.md'), 'utf8')).toMatch(/^name: aiwg-config$/m);
  });

  it('preserves both copies instead of merging into an edited alias', () => {
    const opts = { provider: 'claude', copyStandardSkills: true };
    deploySkills([source('config')], root, opts);
    const skills = path.join(root, '.claude/.aiwg/skills');
    deploySkillDir(source('config'), skills, { provider: 'claude' });
    const file = path.join(skills, 'aiwg-config/SKILL.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^name: aiwg-config$/m, 'name: operator-config'));
    const edited = fs.readFileSync(file), previous = fs.readFileSync(path.join(skills, 'config/SKILL.md'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => deploySkills([source('config')], root, opts)).toThrow(/Edited Claude skill alias destination/);
    expect(fs.readFileSync(file)).toEqual(edited);
    expect(fs.readFileSync(path.join(skills, 'config/SKILL.md'))).toEqual(previous);
  });
});
