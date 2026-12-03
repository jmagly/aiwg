import { usePlatformSimulation } from '../../helpers/windows-simulation.mjs';
/**
 * Regression tests for tools/cli/deploy.mjs
 *
 * Covers the bug where `aiwg sync` exited 254 silently because
 * tools/cli/deploy.mjs did not exist, causing script-runner to fail
 * with ENOENT when sync tried to re-deploy frameworks after an update.
 *
 * @issue deploy-mjs-missing (fixed alongside router-loader tsx fallback)
 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

const simulatePlatform = usePlatformSimulation({ afterEach });

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const DEPLOY_SCRIPT = resolve(__dirname, '../../../tools/cli/deploy.mjs');

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('../../../tools/_resolve-impl.mjs', () => ({
  importImpl: async (_url: string, module: string) => module === 'process/cli-command.mjs'
    ? import('../../../src/process/cli-command.mjs')
    : { boundedExecFileSync: execFile },
}));

describe('tools/cli/deploy.mjs', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  it('exists at the path sync.ts expects', () => {
    // This is the exact path that sync.ts:121 passes to script-runner:
    // runner.run('tools/cli/deploy.mjs', ...)
    expect(existsSync(DEPLOY_SCRIPT)).toBe(true);
  });

  it('is a valid ES module (starts with shebang or import/export)', async () => {
    const { readFileSync } = await import('fs');
    const content = readFileSync(DEPLOY_SCRIPT, 'utf-8');
    // Must be a node-executable script
    expect(content).toMatch(/^#!\/usr\/bin\/env node/);
  });

  it('exports a runnable async function (not empty)', async () => {
    const { readFileSync } = await import('fs');
    const content = readFileSync(DEPLOY_SCRIPT, 'utf-8');
    // Should contain the deploy logic
    expect(content).toContain("['use', framework]");
    expect(content).toContain('boundedExecFileSync');
  });

  it('handles --provider flag', async () => {
    const { readFileSync } = await import('fs');
    const content = readFileSync(DEPLOY_SCRIPT, 'utf-8');
    expect(content).toContain('--provider');
  });

  it('keeps framework and provider values literal and defaults to all', async () => {
    const { runDeploy } = await import('../../../tools/cli/deploy.mjs');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const framework = 'framework with spaces; $(touch injected)';
    const provider = "provider 'quoted'; $(touch injected)";
    await runDeploy([framework, '--provider', provider]);
    expect(execFile).toHaveBeenCalledWith('aiwg', ['use', framework, '--provider', provider], 'long', { stdio: 'inherit' });
    await runDeploy([]);
    expect(execFile).toHaveBeenLastCalledWith('aiwg', ['use', 'all'], 'long', { stdio: 'inherit' });
  });

  it.each([
    { args: ['--provider', 'codex'], expected: ['use', 'all', '--provider', 'codex'] },
    { args: ['sdlc', '--provider', 'codex'], expected: ['use', 'sdlc', '--provider', 'codex'] },
    { args: ['sdlc'], expected: ['use', 'sdlc'] },
    { args: [], expected: ['use', 'all'] },
    { args: ['--provider', 'codex', 'sdlc'], expected: ['use', 'sdlc', '--provider', 'codex'] },
  ])('passes positional framework and provider separately: $args', async ({ args, expected }) => {
    const { runDeploy } = await import('../../../tools/cli/deploy.mjs');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await runDeploy(args);
    expect(execFile).toHaveBeenCalledExactlyOnceWith('aiwg', expected, 'long', { stdio: 'inherit' });
  });

  it.each([['--provider'], ['sdlc', '--provider'], ['--provider', '--unknown'], ['--provider', '']])(
    'rejects a missing provider value without launching: %j', async (...args) => {
      const { runDeploy } = await import('../../../tools/cli/deploy.mjs');
      vi.spyOn(console, 'log').mockImplementation(() => {});
      await expect(runDeploy(args)).rejects.toThrow('--provider requires a value');
      expect(execFile).not.toHaveBeenCalled();
    });

  it('launches the Windows npm shim through Node with literal framework and provider arguments', async () => {
    const { runDeploy } = await import('../../../tools/cli/deploy.mjs');
    const root = mkdtempSync(resolve(tmpdir(), 'aiwg-deploy-shim-'));
    try {
      writeFileSync(resolve(root, 'aiwg.cmd'), '@ECHO off\n"%_prog%" "%dp0%\\entry.mjs" %*\n');
      writeFileSync(resolve(root, 'entry.mjs'), '');
      vi.stubEnv('PATH', root);
      simulatePlatform('win32');
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const framework = 'framework & $(touch injected)';
      const provider = 'provider "quoted"';
      await runDeploy([framework, '--provider', provider]);
      expect(execFile).toHaveBeenLastCalledWith(process.execPath,
        [resolve(root, 'entry.mjs'), 'use', framework, '--provider', provider], 'long', { stdio: 'inherit' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a failed argv launch and exits with status 1', async () => {
    const { runDeploy } = await import('../../../tools/cli/deploy.mjs');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    execFile.mockImplementation(() => { throw new Error('failed child'); });
    await expect(runDeploy(['sdlc'])).rejects.toThrow('exit');
    expect(error).toHaveBeenCalledWith("Deploy failed for 'sdlc': failed child");
    expect(exit).toHaveBeenCalledWith(1);
  });
});
