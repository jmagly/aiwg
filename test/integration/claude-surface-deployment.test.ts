import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('aiwg use emits byte-identical Claude artifacts for CLI and Desktop sessions (#2628)', () => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'aiwg-claude-surfaces-'));
  temporary.push(scratch);
  const project = path.join(scratch, 'project');
  const home = path.join(scratch, 'home');
  mkdirSync(home);
  // Settings contain creation timestamps and their receipt contains a hash.
  // Hold time constant in both sessions so every emitted byte is compared.
  const clock = path.join(scratch, 'fixed-clock.mjs');
  writeFileSync(clock, `const OriginalDate = Date;
globalThis.Date = class extends OriginalDate {
  constructor(...args) { super(...(args.length ? args : ['2026-09-21T00:00:00.000Z'])); }
  static now() { return OriginalDate.parse('2026-09-21T00:00:00.000Z'); }
};\n`);
  const snapshot = (): Record<string, string> => {
    const files: Record<string, string> = {};
    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(file);
        else files[path.relative(project, file)] = readFileSync(file).toString('base64');
      }
    };
    walk(path.join(project, '.claude'));
    for (const name of ['CLAUDE.md', 'AIWG.md', 'WORKSPACE.md']) {
      files[name] = readFileSync(path.join(project, name)).toString('base64');
    }
    return files;
  };

  const deploy = (entrypoint: string): Record<string, string> => {
    rmSync(project, { recursive: true, force: true });
    const bundle = path.join(project, '.aiwg', 'extensions', 'surface-test');
    const write = (relative: string, body: string): void => {
      const file = path.join(bundle, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, body);
    };
    write('manifest.json', JSON.stringify({ id: 'surface-test', type: 'extension', name: 'Surface Test',
      version: '1.0.0', description: 'Offline surface parity fixture', manifestVersion: '1',
      platforms: { claude: 'full' }, keywords: ['test'], deployment: { pathTemplate: '.{platform}/rules/{id}.md' } }));
    write('agents/surface-agent.md', '---\nname: surface-agent\ndescription: Surface agent\nmodel: sonnet\n---\nFollow the rule.\n');
    write('commands/surface-command.md', '---\ndescription: Surface command\n---\nFollow the rule.\n');
    write('skills/surface-skill/SKILL.md', '---\nname: surface-skill\ndescription: Surface skill\n---\nFollow the rule.\n');
    write('rules/surface-rule.md', '---\nname: surface-rule\ndescription: Surface rule\n---\nFollow the rule.\n');
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
      XDG_STATE_HOME: path.join(home, '.local/state'), XDG_CACHE_HOME: path.join(home, '.cache'),
      NO_UPDATE_NOTIFIER: '1', AIWG_CONFIG: path.join(home, '.aiwg'), AIWG_ROOT: root, AIWG_DISABLE_PROCESS_PROVIDER_DETECTION: '1',
      CLAUDE_CODE_ENTRYPOINT: entrypoint, CLAUDECODE: '1' };
    for (const key of ['AIWG_PROVIDER', 'CLAUDECODE_PROVIDER', 'CODEX_HOME', 'AIWG_ARTIFACTS_PATH',
      'AIWG_PROJECT_ARTIFACTS_PATH', 'AIWG_PROJECT_AIWG_DIR', 'AIWG_PROJECT_LOCAL_PATHS',
      'CLAUDE_CODE_DESKTOP_APP_VERSION', 'CLAUDE_CODE_HOST_SESSION_ID']) delete env[key];
    if (entrypoint === 'claude-desktop') {
      env.CLAUDE_CODE_DESKTOP_APP_VERSION = '2.2553.1';
      env.CLAUDE_CODE_HOST_SESSION_ID = 'local_fixture';
    }
    const result = spawnSync(process.execPath, ['--import', clock, path.join(root, 'bin/aiwg.mjs'), 'use', 'surface-test', '--provider', 'claude'],
      { cwd: project, env, encoding: 'utf8', timeout: 60_000 });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const config = JSON.parse(readFileSync(path.join(project, '.aiwg', 'aiwg.config'), 'utf8'));
    expect(Object.keys(config.installed['surface-test'].deployedTo)).toEqual(['claude']);
    return snapshot();
  };

  const cli = deploy('cli');
  expect(Object.keys(cli)).toEqual(expect.arrayContaining([
    '.claude/rules/surface-rule.md', '.claude/settings.json', 'CLAUDE.md',
  ]));
  const desktop = deploy('claude-desktop');
  expect(Object.keys(desktop).sort()).toEqual(Object.keys(cli).sort());
  expect(Object.keys(cli).filter(file => cli[file] !== desktop[file]), 'files with different bytes').toEqual([]);
}, 120_000);
