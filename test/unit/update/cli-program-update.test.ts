// Run both packaged commands through a fake npm replacement and the new release's launcher.
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildCliPackage } from '../../../tools/release/build-cli-package.mjs';
import { createInstallationIdentity } from '../../../src/installation/manager.mjs';

const repo = path.resolve(import.meta.dirname, '../../..');
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

async function installation(name: string) {
  const root = mkdtempSync(path.join(tmpdir(), 'aiwg-cli-self-update-'));
  roots.push(root);
  const prefix = path.join(root, 'prefix');
  const packageRoot = path.join(prefix, 'lib/node_modules', name);
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  const configDir = path.join(home, '.aiwg');
  mkdirSync(configDir, { recursive: true });
  mkdirSync(project);
  mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  await buildCliPackage({ outputDir: packageRoot });
  symlinkSync(path.join(repo, 'node_modules'), path.join(packageRoot, 'node_modules'), 'dir');
  const manifestPath = path.join(packageRoot, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, name, version: '2026.12.4' }));
  const npm = path.join(prefix, 'bin/npm');
  writeFileSync(npm, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.AIWG_TEST_INSTALL_ROOT;
if (process.argv[2] === 'root') { console.log(process.env.AIWG_TEST_NPM_ROOT); process.exit(0); }
fs.appendFileSync(path.join(root, 'npm-calls.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.env.AIWG_TEST_FAIL_UPDATE === '1') process.exit(7);
const file = path.join(root, 'package.json');
fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), version: '2026.12.6' }));
fs.writeFileSync(path.join(root, 'dist/src/cli/router.js'),
  "export async function run(args) { console.log('NEW_RELEASE_CONTINUATION=' + JSON.stringify(args)); }");
`, { mode: 0o755 });
  const identity = createInstallationIdentity({ actualRoot: packageRoot, managerExecutable: npm, checkOnStartup: false });
  writeFileSync(path.join(configDir, 'installation.json'), JSON.stringify(identity));
  return { packageRoot, project, env: {
    PATH: path.dirname(process.execPath), HOME: home, USERPROFILE: home,
    AIWG_CONFIG: configDir, AIWG_TEST_INSTALL_ROOT: packageRoot,
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_DATA_HOME: path.join(home, '.local/share'), XDG_STATE_HOME: path.join(home, '.local/state'),
    npm_config_prefix: prefix, npm_config_cache: path.join(home, '.npm'),
    NO_UPDATE_NOTIFIER: '1', AIWG_RESOLVE_IMPL_FROM: 'dist',
  } };
}

describe('packaged program update takeover', () => {
  it.each([
    ['@aiwg/cli', 'refresh', '--skip-update'],
    ['@aiwg/cli', 'update', '--skip-check'],
    ['aiwg', 'refresh', '--skip-update'],
    ['aiwg', 'update', '--skip-check'],
  ])('%s %s installs its own program and resumes in the new release', async (name, command, skip) => {
    const fixture = await installation(name);
    const result = spawnSync(process.execPath, [path.join(fixture.packageRoot, 'bin/aiwg.mjs'),
      command, '--provider', 'claude', '--version', '2026.12.6', '--offline'], {
      cwd: fixture.project, env: fixture.env, encoding: 'utf8', timeout: 30_000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.error).toBeUndefined();
    expect(result.status, output).toBe(0);
    expect(output).toContain(`NEW_RELEASE_CONTINUATION=${JSON.stringify([command, skip, '--provider', 'claude'])}`);
    expect(JSON.parse(readFileSync(path.join(fixture.packageRoot, 'package.json'), 'utf8')).version).toBe('2026.12.6');
    const calls = readFileSync(path.join(fixture.packageRoot, 'npm-calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(calls).toEqual([['install', '--global', `${name}@2026.12.6`, '--offline']]);
  }, 60_000);

  it.each([
    ['@aiwg/cli', 'refresh'], ['@aiwg/cli', 'update'],
    ['aiwg', 'refresh'], ['aiwg', 'update'],
  ])('%s %s reports a failed program update after continuing', async (name, command) => {
    const fixture = await installation(name);
    // Keep health probes synthetic; the package closure test verifies the shipped doctor.
    writeFileSync(path.join(fixture.packageRoot, 'tools/cli/doctor.mjs'), "console.log('CURRENT_RELEASE_HEALTH_CHECK');");
    const result = spawnSync(process.execPath, [path.join(fixture.packageRoot, 'bin/aiwg.mjs'),
      command, '--provider', 'claude', '--offline'], {
      cwd: fixture.project, env: { ...fixture.env, AIWG_TEST_FAIL_UPDATE: '1' }, encoding: 'utf8', timeout: 30_000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.error).toBeUndefined();
    expect(result.status, output).not.toBe(0);
    expect(output).toContain('Refresh incomplete');
    expect(output.toLowerCase()).toContain('continuing with re-deployment');
    expect(output).not.toContain('NEW_RELEASE_CONTINUATION');
    expect(JSON.parse(readFileSync(path.join(fixture.packageRoot, 'package.json'), 'utf8')).version).toBe('2026.12.4');
    if (command === 'refresh') expect(output).toContain('CURRENT_RELEASE_HEALTH_CHECK');
  }, 60_000);

  // Older releases recorded no package manager for @aiwg/cli.
  async function legacyRun(command: string, npmRoot: (fixture: Awaited<ReturnType<typeof installation>>) => string) {
    const fixture = await installation('@aiwg/cli');
    const identityFile = path.join(fixture.env.AIWG_CONFIG, 'installation.json');
    const { managerExecutable, ...identity } = JSON.parse(readFileSync(identityFile, 'utf8'));
    writeFileSync(identityFile, JSON.stringify({ ...identity, managerExecutable: null }));
    writeFileSync(path.join(fixture.packageRoot, 'tools/cli/doctor.mjs'), "console.log('CURRENT_RELEASE_HEALTH_CHECK');");
    const result = spawnSync(process.execPath, [path.join(fixture.packageRoot, 'bin/aiwg.mjs'),
      command, '--provider', 'claude', '--version', '2026.12.6', '--offline'], {
      cwd: fixture.project, encoding: 'utf8', timeout: 30_000,
      env: { ...fixture.env, AIWG_PACKAGE_MANAGER_EXECUTABLE: managerExecutable, AIWG_TEST_NPM_ROOT: npmRoot(fixture) },
    });
    expect(result.error).toBeUndefined();
    return { fixture, managerExecutable, status: result.status, output: `${result.stdout}\n${result.stderr}`,
      recorded: JSON.parse(readFileSync(identityFile, 'utf8')).managerExecutable };
  }

  it.each(['refresh', 'update'])('%s finds and records npm for an older lightweight installation', async command => {
    const run = await legacyRun(command, fixture => path.resolve(fixture.packageRoot, '../..'));
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('NEW_RELEASE_CONTINUATION');
    expect(run.recorded).toBe(run.managerExecutable);
  }, 60_000);

  it.each(['refresh', 'update'])('%s prints the npm command when npm manages a different installation', async command => {
    const run = await legacyRun(command, fixture => path.join(fixture.project, 'elsewhere'));
    expect(run.status, run.output).not.toBe(0);
    expect(run.output).toContain('npm install --global @aiwg/cli@2026.12.6');
    expect(existsSync(path.join(run.fixture.packageRoot, 'npm-calls.jsonl'))).toBe(false);
    expect(run.recorded).toBeNull();
  }, 60_000);
});
