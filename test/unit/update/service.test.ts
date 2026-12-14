import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectInstallMode, updateInstallation } from '../../../src/update/service.mjs';
import { createInstallationIdentity } from '../../../src/installation/manager.mjs';

const roots: string[] = [];

function packageRoot(name: string, source = false): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-update-service-'));
  roots.push(root);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name }));
  if (source) fs.mkdirSync(path.join(root, '.git'));
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('install-aware update service', () => {
  it('detects full npm, lightweight web, and source distributions', async () => {
    await expect(detectInstallMode({
      packageRoot: packageRoot('aiwg'),
      config: { channel: 'stable' },
    })).resolves.toMatchObject({ mode: 'npm', packageName: 'aiwg' });
    await expect(detectInstallMode({
      packageRoot: packageRoot('@aiwg/cli'),
      config: { channel: 'stable' },
    })).resolves.toMatchObject({ mode: 'web', packageName: '@aiwg/cli' });
    await expect(detectInstallMode({
      packageRoot: packageRoot('aiwg', true),
      config: { channel: 'stable' },
    })).resolves.toMatchObject({ mode: 'source' });
  });

  it.each([
    ['stable', 'aiwg@latest'],
    ['next', 'aiwg@next'],
    ['nightly', 'aiwg@nightly'],
  ])('preserves the %s npm channel', async (channel, expectedPackage) => {
    const execute = vi.fn();
    const root = packageRoot('aiwg');
    const managerExecutable = path.join(root, 'canonical-npm');
    fs.writeFileSync(managerExecutable, '');
    fs.chmodSync(managerExecutable, 0o755);
    const result = await updateInstallation({
      packageRoot: root,
      config: { channel },
      managerExecutable,
      execute,
    });
    expect(execute).toHaveBeenCalledWith(
      managerExecutable,
      ['install', '--global', expectedPackage],
      { stdio: 'inherit' },
    );
    expect(result).toMatchObject({ mode: 'npm', channel, status: 'updated' });
  });

  it('uses the recorded package manager when PATH points at another manager', async () => {
    const root = packageRoot('aiwg');
    const canonicalManager = path.join(root, 'nvm', 'bin', 'npm');
    fs.mkdirSync(path.dirname(canonicalManager), { recursive: true });
    fs.writeFileSync(canonicalManager, '');
    fs.chmodSync(canonicalManager, 0o755);
    const execute = vi.fn();
    await updateInstallation({
      packageRoot: root,
      config: { channel: 'stable' },
      managerExecutable: canonicalManager,
      env: { PATH: '/opt/homebrew/bin' },
      execute,
    });
    expect(execute).toHaveBeenCalledWith(
      canonicalManager,
      ['install', '--global', 'aiwg@latest'],
      { stdio: 'inherit' },
    );
  });

  it('routes a Windows npm.cmd path with spaces through the command interpreter', async () => {
    const root = packageRoot('aiwg');
    const managerExecutable = path.join(root, 'Program Files %PATH% & 100%', 'nodejs', 'npm.cmd');
    fs.mkdirSync(path.dirname(managerExecutable), { recursive: true });
    fs.writeFileSync(managerExecutable, '');
    fs.chmodSync(managerExecutable, 0o755);
    const execute = vi.fn();

    await updateInstallation({
      packageRoot: root,
      config: { channel: 'stable' },
      managerExecutable,
      platform: 'win32',
      env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      execute,
    });

    expect(execute).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\cmd.exe',
      ['/d', '/v:off', '/s', '/c', `"${root.replace(/ /g, '^ ')}${path.sep}Program^ Files^ ^%PATH^%^ ^&^ 100^%${path.sep}nodejs${path.sep}npm.cmd ^^^"install^^^" ^^^"--global^^^" ^^^"aiwg@latest^^^""`],
      { stdio: 'inherit', windowsVerbatimArguments: true },
    );
  });

  it('blocks an npm update when a different global package root wins PATH', async () => {
    const canonicalRoot = packageRoot('aiwg');
    const actualRoot = packageRoot('aiwg');
    const managerExecutable = path.join(canonicalRoot, 'npm');
    fs.writeFileSync(managerExecutable, '');
    fs.chmodSync(managerExecutable, 0o755);
    const identity = createInstallationIdentity({ actualRoot: canonicalRoot, managerExecutable });
    const execute = vi.fn();
    await expect(updateInstallation({
      packageRoot: actualRoot,
      config: { channel: 'stable', installation: identity },
      execute,
    })).rejects.toMatchObject({ code: 'AIWG_INSTALLATION_DRIFT' });
    expect(execute).not.toHaveBeenCalled();
  });

  function webInstall() {
    const root = packageRoot('@aiwg/cli');
    const managerExecutable = path.join(root, 'npm');
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    fs.writeFileSync(managerExecutable, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(path.join(__dirname, 'npm-args.json'), JSON.stringify(process.argv.slice(2)));
if (process.env.FAIL_UPDATE === '1') process.exit(7);
fs.writeFileSync(path.join(__dirname, 'package.json'), JSON.stringify({name:'@aiwg/cli',version:'2026.12.6'}));
`, { mode: 0o755 });
    const installation = createInstallationIdentity({ actualRoot: root, method: 'web', managerExecutable });
    return { root, installation, options: {
      packageRoot: root, configDir: home, config: { channel: 'stable', installation },
      execOptions: { env: { HOME: home, npm_config_prefix: root }, stdio: 'pipe' },
    } };
  }

  it.each([
    ['stable', undefined, '@aiwg/cli@latest'],
    ['next', undefined, '@aiwg/cli@next'],
    ['nightly', undefined, '@aiwg/cli@nightly'],
    ['stable', '2026.12.6', '@aiwg/cli@2026.12.6'],
  ])('updates a legacy web identity through npm (%s, %s) before resources', async (channel, version, target) => {
    const { root, options } = webInstall();
    const refreshWebResources = vi.fn(async () => {
      expect(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version).toBe('2026.12.6');
      return { version: '2026.12.6' };
    });
    const result = await updateInstallation({ ...options, channel, version, refreshWebResources });
    expect(JSON.parse(fs.readFileSync(path.join(root, 'npm-args.json'), 'utf8')))
      .toEqual(['install', '--global', target]);
    expect(refreshWebResources).toHaveBeenCalledWith(version ?? channel);
    expect(result).toMatchObject({ mode: 'web', status: 'updated', changed: true });
  });

  it('reports a resource 401 in one line and keeps program success', async () => {
    const { options } = webInstall();
    const result = await updateInstallation({ ...options,
      refreshWebResources: async () => { throw new Error('channel stable fetch failed (401): fixture\nHTTP failure'); },
    });
    expect(result.status).toBe('updated');
    expect(result.message.split('\n')).toHaveLength(2);
    expect(result.message).toContain('401');
    expect(result.message).toContain('keeping cached resources');
  });

  it('does not refresh resources or claim success when npm fails', async () => {
    const { options } = webInstall();
    const refreshWebResources = vi.fn();
    await expect(updateInstallation({ ...options, refreshWebResources,
      execOptions: { ...options.execOptions, env: { ...options.execOptions.env, FAIL_UPDATE: '1' } },
    })).rejects.toMatchObject({ status: 7 });
    expect(refreshWebResources).not.toHaveBeenCalled();
  });

  it('gives the exact npm recovery command for a web identity without a recorded manager', async () => {
    const { installation, options } = webInstall();
    await expect(updateInstallation({ ...options, version: '2026.12.6',
      config: { channel: 'stable', installation: { ...installation, managerExecutable: null } },
    })).rejects.toThrow('Run: npm install --global @aiwg/cli@2026.12.6');
  });

  it('does not persist a transient test/embedded config as global identity', async () => {
    const { installation, options } = webInstall();
    await updateInstallation({ ...options, identity: installation, config: { channel: 'stable' },
      refreshWebResources: async () => ({ version: '2026.12.6' }),
    });
    expect(fs.existsSync(path.join(options.configDir, 'installation.json'))).toBe(false);
  });

  it('does not fetch or self-install during a web-backed dry run', async () => {
    const { options, root } = webInstall();
    const refreshWebResources = vi.fn();
    const result = await updateInstallation({ ...options, dryRun: true, refreshWebResources });
    expect(fs.existsSync(path.join(root, 'npm-args.json'))).toBe(false);
    expect(refreshWebResources).not.toHaveBeenCalled();
    expect(result).toMatchObject({ mode: 'web', status: 'dry-run', changed: false });
    expect(result.message).toContain('@aiwg/cli@latest');
  });

  it('updates the program in offline mode and keeps cached resources', async () => {
    const { options, root } = webInstall();
    const refreshWebResources = vi.fn();
    const result = await updateInstallation({ ...options, offline: true, refreshWebResources });
    expect(JSON.parse(fs.readFileSync(path.join(root, 'npm-args.json'), 'utf8')))
      .toEqual(['install', '--global', '@aiwg/cli@latest', '--offline']);
    expect(refreshWebResources).not.toHaveBeenCalled();
    expect(result).toMatchObject({ mode: 'web', status: 'updated' });
    expect(result.message).toContain('keeping cached resources');
  });

  it('does not overwrite a source checkout', async () => {
    const execute = vi.fn();
    const result = await updateInstallation({
      packageRoot: packageRoot('aiwg', true),
      config: { channel: 'stable' },
      execute,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result).toMatchObject({ mode: 'source', status: 'manual', changed: false });
    expect(result.message).toContain('git pull --ff-only');
  });
});
