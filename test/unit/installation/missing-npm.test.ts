// Exercise a real packaged launcher with a copied Node runtime that has no npm.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildCliPackage } from '../../../tools/release/build-cli-package.mjs';
import { assertCanonicalInstallation, inspectInstallation } from '../../../src/installation/manager.mjs';
import { updateInstallation } from '../../../src/update/service.mjs';

const repo = path.resolve(import.meta.dirname, '../../..');
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));
// Build the package once per file; each test gets its own runtime, config and project.
let shared = '', packageRoot = '';
beforeAll(async () => {
  shared = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-no-npm-pkg-'));
  packageRoot = path.join(shared, "package install's root");
  await buildCliPackage({ outputDir: packageRoot });
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(packageRoot, 'node_modules'), 'dir');
  const manifest = path.join(packageRoot, 'package.json');
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), name: 'aiwg' }));
}, 120_000);
afterAll(() => { if (shared) fs.rmSync(shared, { recursive: true, force: true }); });

async function fixture(method: 'npm' | 'web' = 'npm') {
  const manifest = path.join(packageRoot, 'package.json');
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), name: method === 'web' ? '@aiwg/cli' : 'aiwg' }));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-no-npm-'));
  roots.push(root);
  const runtime = path.join(root, 'runtime');
  const configDir = path.join(root, 'config');
  const project = path.join(root, 'project');
  for (const directory of [runtime, configDir, project]) fs.mkdirSync(directory);
  // A symlink would resolve execPath back to the host's Node prefix and find npm.
  const node = path.join(runtime, path.basename(process.execPath));
  fs.copyFileSync(process.execPath, node);
  fs.chmodSync(node, 0o755);
  const env = {
    PATH: runtime, HOME: root, USERPROFILE: root,
    XDG_CONFIG_HOME: path.join(root, 'xdg'), AIWG_CONFIG: configDir,
    AIWG_ARTIFACTS_PATH: path.join(root, 'artifacts'),
    NO_UPDATE_NOTIFIER: '1', AIWG_NO_UPDATE_CHECK: '1', AIWG_TELEMETRY_DISABLED: '1',
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  function run(args: string[], api = false) {
    // The packaged API is the compiled public src/api/index.ts entry point.
    const entry = pathToFileURL(path.join(packageRoot, 'dist/src/api/index.js')).href;
    const invocation = api ? ['--input-type=module', '--eval',
      `const { run } = await import(${JSON.stringify(entry)}); await run(${JSON.stringify(args)});`]
      : [path.join(packageRoot, 'bin/aiwg.mjs'), ...args];
    const result = spawnSync(node, invocation, {
      cwd: project, env, encoding: 'utf8', timeout: 30_000,
    });
    expect(result.error).toBeUndefined();
    return result;
  }
  function identity() {
    return JSON.parse(fs.readFileSync(path.join(configDir, 'installation.json'), 'utf8'));
  }
  return { packageRoot, runtime, configDir, project, run, identity };
}

function expectMissingManager(result: ReturnType<Awaited<ReturnType<typeof fixture>>['run']>) {
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain('no npm package manager executable is recorded');
  expect(result.stderr).toContain('Other commands remain available');
  expect(result.stderr).toContain('aiwg installation switch --root');
  expect(result.stderr).toMatch(/--method (?:npm|web) --manager <absolute-path-to-npm>/);
  expect(result.stderr).not.toContain('installation identity drift');
}

describe('npm package on a Node-only host (#5091)', () => {
  it('records a non-drifting null manager and runs first and subsequent mutations', async () => {
    const f = await fixture();
    for (const value of ['false', 'true']) {
      const result = f.run(['config', 'set', '--project', 'parallelism.worker_dispatch', value]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).not.toContain('installation identity drift');
      const config = JSON.parse(fs.readFileSync(path.join(f.project, '.aiwg/aiwg.config'), 'utf8'));
      expect(config.parallelism.worker_dispatch).toBe(value === 'true');
      expect(f.identity()).toMatchObject({ method: 'npm', root: f.packageRoot, managerExecutable: null });
      expect(inspectInstallation({ actualRoot: f.packageRoot, identity: f.identity() }))
        .toMatchObject({ state: 'aligned', drift: [] });
    }
    const before = fs.readFileSync(path.join(f.configDir, 'installation.json'));
    for (const command of ['update', 'refresh', '-update', '--update', 'upgrade', '--refresh', 'sync', '--sync']) {
      expectMissingManager(f.run([command]));
      expectMissingManager(f.run([command, '--dry-run']));
      expect(fs.readFileSync(path.join(f.configDir, 'installation.json'))).toEqual(before);
    }
  }, 60_000);

  it.each(['npm', 'web'] as const)('refuses all public API maintenance paths for %s without redeploying', async method => {
    const f = await fixture(method);
    expect(f.run(['config', 'set', '--project', 'parallelism.worker_dispatch', 'false']).status).toBe(0);
    for (const command of ['update', 'refresh', 'sync', 'upgrade']) {
      for (const flags of [[], ['--dry-run']]) {
        const result = f.run([command, ...flags, '--provider', 'claude'], true);
        expectMissingManager(result);
        expect(result.stdout).not.toMatch(/Continuing with re-deployment|Would re-deploy|Refresh complete/);
      }
    }
  }, 120_000);

  it.each(['npm', 'web'] as const)('keeps help and manager-free flags usable for %s', async method => {
    const f = await fixture(method);
    for (const command of ['update', 'refresh', 'sync', 'upgrade']) {
      for (const flag of ['--help', '-h']) {
        const result = f.run([command, flag]);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).not.toContain('no npm package manager');
      }
    }
    for (const args of [
      ['update', '--skip-check'], ['upgrade', '--skip-check'],
      ['refresh', '--skip-update'], ['sync', '--skip-update'],
      ['refresh', '--packages-only'], ['sync', '--packages-only'],
    ]) {
      // No configured frameworks/packages: these paths stay entirely local.
      const result = f.run([...args, '--provider', 'claude', '--dry-run']);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).not.toContain('no npm package manager');
    }
    expectMissingManager(f.run(['update', '--dry-run']));
    expectMissingManager(f.run(['refresh', '--dry-run']));
  }, 120_000);

  it('supports a newer launcher with an older installation manager', async () => {
    const f = await fixture();
    const file = path.join(f.packageRoot, 'dist/src/installation/manager.mjs');
    const before = fs.readFileSync(file, 'utf8');
    const router = path.join(f.packageRoot, 'dist/src/cli/router.js');
    const beforeRouter = fs.readFileSync(router, 'utf8');
    try {
      fs.writeFileSync(router, "export async function run() { console.log('OLDER_ROUTER'); }");
      fs.writeFileSync(file, before.replace('export function assertInstallationUpdateManager(', 'function assertInstallationUpdateManager('));
      const result = f.run(['update', '--dry-run']);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('OLDER_ROUTER');
      expect(result.stderr).not.toContain('is not a function');
    } finally { fs.writeFileSync(file, before); fs.writeFileSync(router, beforeRouter); }
  }, 60_000);

  it('keeps an unrecorded preview available when npm resolves beside Node', async () => {
    const f = await fixture();
    const npm = path.join(f.runtime, process.platform === 'win32' ? 'npm.cmd' : 'npm');
    fs.writeFileSync(npm, '', { mode: 0o755 });
    const result = f.run(['update', '--dry-run']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain('no npm package manager executable is recorded');
    expect(result.stdout).toContain('Would update aiwg@latest through the recorded package manager');
    expect(fs.existsSync(path.join(f.configDir, 'installation.json'))).toBe(false);
  }, 60_000);

  it.each(['update', 'refresh'])('refuses %s on first run with the cause and an executable recovery command', async command => {
    const f = await fixture();
    const result = f.run([command]);
    expectMissingManager(result);
    expect(f.identity()).toMatchObject({ method: 'npm', managerExecutable: null });
    const manager = path.join(f.configDir, 'fake-npm');
    fs.writeFileSync(manager, `#!${process.execPath}\nconsole.log('0.0.0');\n`, { mode: 0o755 });
    const fix = result.stderr.split('\n').find(line => line.startsWith('aiwg installation switch --root '));
    expect(fix).toBeDefined();
    if (process.platform !== 'win32') {
      // Execute the printed shell command, including its quoted root with an apostrophe.
      const repair = spawnSync('/bin/sh', ['-c', fix!.replace(/^aiwg /, '"$NODE" "$LAUNCHER" ')
        .replace('<absolute-path-to-npm>', '"$MANAGER"')], {
        cwd: f.project, encoding: 'utf8', timeout: 30_000,
        env: { HOME: f.configDir, AIWG_CONFIG: f.configDir, NO_UPDATE_NOTIFIER: '1',
          NODE: process.execPath, LAUNCHER: path.join(f.packageRoot, 'bin/aiwg.mjs'), MANAGER: manager },
      });
      expect(repair.status, repair.stderr).toBe(0);
    } else {
      expect(f.run(['installation', 'switch', '--root', f.packageRoot, '--method', 'npm', '--manager', manager]).status).toBe(0);
    }
    expect(f.identity().managerExecutable).toBe(manager);
    expect(assertCanonicalInstallation({ actualRoot: f.packageRoot, identity: f.identity() }).state).toBe('aligned');
  }, 60_000);

  it('still blocks a mutation when a null-manager record names a different install', async () => {
    const f = await fixture();
    expect(f.run(['config', 'set', '--project', 'parallelism.worker_dispatch', 'false']).status).toBe(0);
    const other = path.join(f.project, 'other-package');
    fs.mkdirSync(other);
    const file = path.join(f.configDir, 'installation.json');
    fs.writeFileSync(file, JSON.stringify({ ...f.identity(), root: other }));
    const before = fs.readFileSync(file);
    for (const args of [
      ['config', 'set', '--project', 'parallelism.worker_dispatch', 'true'],
      ['effect', 'keys', 'adopt'], ['update'], ['refresh'],
    ]) {
      const result = f.run(args);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('installation identity drift detected');
      expect(result.stderr).toContain('differs from canonical root');
      expect(result.stderr).toContain('all commands outside read-only recovery and installation repair');
      expect(result.stderr).not.toContain('Other commands remain available');
      expect(fs.readFileSync(file)).toEqual(before);
    }
    const config = JSON.parse(fs.readFileSync(path.join(f.project, '.aiwg/aiwg.config'), 'utf8'));
    expect(config.parallelism.worker_dispatch).toBe(false);
  }, 60_000);

  it('still treats a missing recorded executable as drift', async () => {
    const f = await fixture();
    expect(f.run(['config', 'set', '--project', 'parallelism.worker_dispatch', 'false']).status).toBe(0);
    const file = path.join(f.configDir, 'installation.json');
    fs.writeFileSync(file, JSON.stringify({ ...f.identity(), managerExecutable: path.join(f.configDir, 'removed-npm') }));
    const result = f.run(['config', 'set', '--project', 'parallelism.worker_dispatch', 'true']);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('recorded manager executable is missing or not executable');
    expect(result.stderr).toContain('installation identity drift detected');
  }, 60_000);

  it('refuses the shared update service before executing any manager', async () => {
    const f = await fixture();
    f.run(['config', 'set', '--project', 'parallelism.worker_dispatch', 'false']);
    const execute = vi.fn();
    await expect(updateInstallation({ packageRoot: f.packageRoot, config: { installation: f.identity() }, execute }))
      .rejects.toMatchObject({ code: 'AIWG_INSTALLATION_MANAGER_MISSING',
        message: expect.stringContaining('--method npm --manager <absolute-path-to-npm>') });
    expect(execute).not.toHaveBeenCalled();
  }, 60_000);
});
