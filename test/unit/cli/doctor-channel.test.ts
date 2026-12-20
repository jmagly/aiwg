/** Regression checks for npm channel roots and doctor's installation diagnostic. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInstallationIdentity, saveInstallationIdentity } from '../../../src/installation/manager.mjs';

// Doctor may probe executables, but this suite must remain offline. Keep the
// channel manager, its config/identity readers, and doctor itself real.
vi.mock('node:child_process', async importOriginal => {
  const { discoveryChild } = await import('../../helpers/doctor-discovery-child.mjs');
  return {
    ...await importOriginal<typeof import('node:child_process')>(),
    execFileSync: vi.fn(() => ''),
    spawn: vi.fn(() => discoveryChild()),
  };
});

const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
const packageFile = path.join(packageRoot, 'package.json');
let root: string;
let npmRoot: string;
let project: string;
let previousExitCode: typeof process.exitCode;

async function configure(channel: string, version = '2026.4.0') {
  await writeFile(path.join(root, 'config/channel.json'), JSON.stringify({ channel }));
  saveInstallationIdentity(createInstallationIdentity({
    actualRoot: npmRoot, method: 'npm', runMode: 'normal', channel,
    edgePath: path.join(root, 'edge'), managerExecutable: process.execPath,
  }));
  // Version metadata is a dependency fixture; getVersionInfo still performs
  // real channel selection, identity loading and metadata parsing.
  const read = fs.readFile.bind(fs);
  vi.spyOn(fs, 'readFile').mockImplementation(((file: any, ...args: any[]) => {
    if (String(file) === packageFile) return Promise.resolve(JSON.stringify({ name: 'aiwg', version }));
    return (read as any)(file, ...args);
  }) as typeof fs.readFile);
}

async function channelManager() {
  return import('../../../src/channel/manager.mjs');
}

async function installationDiagnostic() {
  vi.spyOn(process, 'cwd').mockReturnValue(project);
  vi.spyOn(process, 'argv', 'get').mockReturnValue([process.execPath, 'doctor.mjs', '--no-budget-check']);
  vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { runDoctor } = await import('../../../tools/cli/doctor.mjs');
  await runDoctor();
  const rows = output.mock.calls.map(args => args.join(' ')).filter(line => line.includes('AIWG Installation:'));
  expect(rows).toHaveLength(1);
  return rows[0];
}

beforeEach(async () => {
  previousExitCode = process.exitCode;
  vi.resetModules();
  root = await mkdtemp(path.join(tmpdir(), 'aiwg-doctor-channel-'));
  npmRoot = path.join(root, 'npm/lib/node_modules/aiwg');
  project = path.join(root, 'project');
  for (const dir of [npmRoot, project, path.join(root, 'config'), path.join(root, 'edge')]) {
    await mkdir(dir, { recursive: true });
  }
  for (const [key, value] of Object.entries({
    HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'),
    XDG_CONFIG_HOME: path.join(root, 'xdg'), XDG_DATA_HOME: path.join(root, 'data'),
    AIWG_CONFIG: path.join(root, 'config'), AIWG_USER_REGISTRY_PATH: path.join(root, 'registry.json'),
    AIWG_RESOLVE_IMPL_FROM: 'src', AIWG_NO_UPDATE_CHECK: '1', AIWG_CLI_DRY_RUN: '0',
  })) vi.stubEnv(key, value);
  vi.stubEnv('AIWG_ROOT', '');
});
afterEach(async () => {
  process.exitCode = previousExitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('doctor channel awareness', () => {
  describe('getFrameworkRoot resolution', () => {
    it('resolves to npm global path on stable channel', async () => {
      await configure('stable');
      const root = await (await channelManager()).getFrameworkRoot();
      expect(root).toBe(npmRoot);
      expect(root).not.toContain('.local/share/ai-writing-guide');
    });
    it('resolves to npm global path on next channel (rc install)', async () => {
      await configure('next', '2026.4.0-rc.8');
      const root = await (await channelManager()).getFrameworkRoot();
      expect(root).toBe(npmRoot);
      expect(root).not.toContain('ai-writing-guide');
    });
    it('resolves to edge path when channel is edge', async () => {
      await configure('edge');
      expect(await (await channelManager()).getFrameworkRoot()).toBe(path.join(root, 'edge'));
    });
  });
  describe('getVersionInfo channel label', () => {
    it('includes [next] label for rc builds', async () => {
      await configure('next', '2026.4.0-rc.8');
      const info = await (await channelManager()).getVersionInfo();
      expect(info.channel).toBe('next');
      expect(info.version).toBe('2026.4.0-rc.8');
    });
    it('includes [nightly] label for nightly builds', async () => {
      await configure('nightly', '2026.4.0-nightly.20260404');
      const info = await (await channelManager()).getVersionInfo();
      expect(info.channel).toBe('nightly');
      expect(info.version).toBe('2026.4.0-nightly.20260404');
    });
    it('reports stable channel without suffix for stable builds', async () => {
      await configure('stable');
      const info = await (await channelManager()).getVersionInfo();
      expect(info.channel).toBe('stable');
      expect(info.version).toBe('2026.4.0');
      expect(info.version).not.toContain('-');
    });
  });
  describe('doctor installation check logic', () => {
    it('does not emit false-positive error when npm global root exists', async () => {
      await configure('next');
      const output = await installationDiagnostic();
      expect(output).toContain(`✓ AIWG Installation: Found at ${npmRoot}`);
    });
    it('reports error with the actual checked path (not legacy edge path)', async () => {
      await configure('next');
      await rm(npmRoot, { recursive: true });
      const output = await installationDiagnostic();
      expect(output).toContain(`✗ AIWG Installation: AIWG not found at ${npmRoot}. Run: npm install -g aiwg`);
      expect(output).not.toContain('ai-writing-guide');
    });
  });
});
