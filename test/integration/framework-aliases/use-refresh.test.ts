// Exercise every shared registry alias through the compiled public CLI lifecycle.
import { afterEach, beforeAll, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REGISTRY_ID_TO_USE_NAME } from '../../../src/config/framework-aliases.js';
import { assertFreshCliBuild } from '../../helpers/compiled-cli-freshness.js';
import { writeAliasSources } from '../../fixtures/deployment/framework-aliases.js';

const root = path.resolve(import.meta.dirname, '../../..');
let scratch: string;
beforeAll(() => assertFreshCliBuild(root));
afterEach(() => { if (scratch) fs.rmSync(scratch, { recursive: true, force: true }); });

function setup() {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-alias-refresh-'));
  const project = path.join(scratch, 'project');
  const source = path.join(scratch, 'source');
  const config = path.join(scratch, 'config');
  const home = path.join(scratch, 'home');
  for (const dir of [project, config, home]) fs.mkdirSync(dir);
  writeAliasSources(root, source);
  fs.writeFileSync(path.join(config, 'channel.json'), JSON.stringify({
    channel: 'edge', edgePath: source, devMode: true, checkOnStartup: false,
  }));
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, AIWG_CONFIG: config,
    AIWG_ROOT: source, AIWG_RESOLVE_IMPL_FROM: 'dist',
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_CACHE_HOME: path.join(home, '.cache'), XDG_STATE_HOME: path.join(home, '.state'),
    TMPDIR: scratch, AIWG_NO_UPDATE_CHECK: '1', NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' };
  const cli = (...args: string[]) => {
    const result = spawnSync(process.execPath, [path.join(root, 'bin/aiwg.mjs'), ...args], {
      cwd: project, env, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024,
    });
    expect(result.error, result.stdout + result.stderr).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return result.stdout + result.stderr;
  };
  const configFile = path.join(project, '.aiwg/aiwg.config');
  const readConfig = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const payload = () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
      entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
    return Object.fromEntries(walk(path.join(project, '.claude'))
      .filter(file => !file.endsWith('.aiwg-manifest.json'))
      .map(file => [path.relative(project, file), fs.readFileSync(file, 'utf8')]));
  };
  return { cli, readConfig, configFile, payload };
}

it.each(Object.entries(REGISTRY_ID_TO_USE_NAME))('normalizes use %s to %s and refreshes', (id, name) => {
  const f = setup();
  f.cli('use', id, '--provider', 'claude', '--no-hooks', '--no-context-files');
  expect(Object.keys(f.readConfig().installed)).toEqual([name]);
  const before = f.payload();
  expect(Object.keys(before).some(file => file.endsWith(`/${name}-probe/SKILL.md`))).toBe(true);
  f.cli('refresh', '--skip-update', '--provider', 'claude');
  expect(Object.keys(f.readConfig().installed)).toEqual([name]);
  for (const [file, content] of Object.entries(before)) expect(f.payload()[file], file).toBe(content);
}, 150_000);

it('refreshes a legacy cicd-complete key while retaining every deployed payload', () => {
  const f = setup();
  f.cli('use', 'cicd', '--provider', 'claude', '--no-hooks', '--no-context-files');
  const config = f.readConfig();
  config.installed['cicd-complete'] = config.installed.cicd;
  delete config.installed.cicd;
  fs.writeFileSync(f.configFile, JSON.stringify(config));
  const before = f.payload();
  expect(Object.keys(before).length).toBeGreaterThan(0);
  f.cli('refresh', '--skip-update', '--provider', 'claude');
  expect(Object.keys(f.readConfig().installed)).toEqual(['cicd-complete']);
  for (const [file, content] of Object.entries(before)) expect(f.payload()[file], file).toBe(content);
}, 150_000);
