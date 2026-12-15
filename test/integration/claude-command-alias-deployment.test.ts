// Exercise public copy, discovery, upgrade and removal with an isolated HOME.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';
import { deploySkillDir } from '../../tools/agents/providers/base-skill-copy.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const names = ['config', 'skills', 'install', 'update', 'export', 'checkpoint', 'session', 'feedback'];
const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content);
}

it.each(['--copy', '--copy-all'])('protects Claude commands through %s, refresh and removal at both scopes', mode => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-5011-cli-')); temporary.push(scratch);
  const project = path.join(scratch, 'project'), home = path.join(scratch, 'home');
  fs.mkdirSync(project); fs.mkdirSync(home);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home,
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local/share'), XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local/state'), AIWG_CONFIG: path.join(home, '.aiwg'),
    AIWG_USER_REGISTRY_PATH: path.join(home, '.aiwg/installed.json'), AIWG_ROOT: ROOT,
    AIWG_RESOLVE_IMPL_FROM: 'dist', AIWG_DISABLE_PROCESS_PROVIDER_DETECTION: '1', NO_UPDATE_NOTIFIER: '1' };
  for (const key of ['AIWG_ARTIFACTS_PATH', 'AIWG_PROJECT_ARTIFACTS_PATH', 'AIWG_PROJECT_AIWG_DIR',
    'AIWG_PROJECT_LOCAL_PATHS', 'CODEX_HOME']) delete env[key];
  const cli = (...args: string[]) => {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'bin/aiwg.mjs'), ...args],
      { cwd: project, env, encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024 });
    expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error || ''}`).toBe(0);
    return result.stdout + result.stderr;
  };
  // A real project bundle must keep its name when the packaged skills are present too.
  const local = path.join(project, '.aiwg/addons/own');
  write(path.join(local, 'manifest.json'), JSON.stringify({ id: 'own', type: 'addon', name: 'Own',
    version: '1.0.0', description: 'Local fixture', manifestVersion: '1', keywords: ['test'],
    deployment: { pathTemplate: '.aiwg/addons/own' }, addonConfig: { entry: { skills: 'skills/' } },
    platforms: { claude: 'full' } }));
  const own = '---\nname: config\ndescription: Project configuration skill\n---\nProject instructions\n';
  write(path.join(local, 'skills/config/SKILL.md'), own);
  cli('use', 'own', '--provider', 'claude', mode);
  const ownFile = path.join(project, '.claude/skills/config/SKILL.md');
  const ownBytes = fs.readFileSync(ownFile);

  const oldProject = path.join(project, '.claude/.aiwg/skills');
  const oldUser = path.join(home, '.claude/skills');
  for (const skills of [oldProject, oldUser]) {
    for (const name of ['config', 'feedback']) {
      deploySkillDir(path.join(ROOT, 'agentic/code/addons/aiwg-utils/skills', name), skills, { provider: 'claude' });
    }
    fs.appendFileSync(path.join(skills, 'feedback/SKILL.md'), `\nOperator ${skills === oldUser ? 'user' : 'project'} edit\n`);
  }
  const userEdited = fs.readFileSync(path.join(oldUser, 'feedback/SKILL.md'));
  const projectEdited = fs.readFileSync(path.join(oldProject, 'feedback/SKILL.md'));
  cli('use', 'aiwg-utils', '--provider', 'claude', mode, '--no-project-local');
  const use = () => cli('use', 'media-curator', '--provider', 'claude', '--scope', 'user', mode, '--no-project-local', '--no-utils');
  const output = use();
  expect(output).toMatch(/kept \(operator-edited/);
  const aliasFile = (base: string, name: string) => path.join(base,
    base === home ? '.claude/skills' : '.claude/.aiwg/skills', `aiwg-${name}/SKILL.md`);
  for (const base of [project, home]) {
    for (const name of names) expect(fs.readFileSync(aliasFile(base, name), 'utf8'))
      .toMatch(new RegExp(`^name: aiwg-${name}$`, 'm'));
  }
  expect(fs.existsSync(path.join(oldProject, 'config'))).toBe(false);
  expect(fs.readFileSync(path.join(oldUser, 'config/SKILL.md'))).toEqual(ownBytes);
  expect(fs.readFileSync(ownFile)).toEqual(ownBytes);
  expect(fs.readFileSync(path.join(oldProject, 'feedback/SKILL.md'))).toEqual(projectEdited);
  expect(fs.readFileSync(path.join(oldUser, 'feedback/SKILL.md'))).toEqual(userEdited);

  // Source-facing index identity is independent of native deployment aliases.
  for (const name of names) {
    const shown = cli('show', 'skill', name, '--json', '--backend', 'local', '--graph', 'framework');
    expect(JSON.parse(shown).name).toBe(name);
    const found = cli('discover', name, '--format', 'json', '--limit', '100', '--backend', 'local');
    expect(found).toMatch(new RegExp(`"name"\\s*:\\s*"${name}"`));
  }
  const bytes = names.map(name => fs.readFileSync(aliasFile(project, name)));
  use();
  names.forEach((name, index) => expect(fs.readFileSync(aliasFile(project, name))).toEqual(bytes[index]));
  const preview = cli('remove', 'media-curator', '--provider', 'claude', '--dry-run');
  expect(preview).toContain('aiwg-export/SKILL.md');
  expect(fs.existsSync(aliasFile(project, 'export'))).toBe(true);
  cli('remove', 'media-curator', '--provider', 'claude');
  expect(fs.existsSync(aliasFile(project, 'export'))).toBe(false);
  cli('remove', 'media-curator', '--provider', 'claude', '--scope', 'user');
  expect(fs.existsSync(aliasFile(home, 'export'))).toBe(false);
  cli('remove', 'aiwg-utils', '--provider', 'claude');
  for (const name of names.filter(name => name !== 'export')) expect(fs.existsSync(aliasFile(project, name))).toBe(false);
  expect(fs.readFileSync(ownFile)).toEqual(ownBytes);
  expect(fs.readFileSync(path.join(oldProject, 'feedback/SKILL.md'))).toEqual(projectEdited);
  expect(fs.readFileSync(path.join(oldUser, 'feedback/SKILL.md'))).toEqual(userEdited);
}, 900_000);
