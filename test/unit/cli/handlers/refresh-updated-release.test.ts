/** Refresh hands over after the package changes, and never reports a failed deploy as complete. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const state = vi.hoisted(() => ({ root: '', run: vi.fn(), use: vi.fn(), config: vi.fn() }));
vi.mock('../../../../src/cli/handlers/script-runner.js', () => ({ createScriptRunner: () => ({ run: state.run }) }));
vi.mock('../../../../src/cli/handlers/use.js', () => ({ createUseHandler: () => ({ execute: state.use }) }));
vi.mock('../../../../src/artifacts/framework-capabilities.js', () => ({ refreshFrameworkCapabilities: vi.fn() }));
vi.mock('../../../../src/channel/manager.mjs', () => ({ getFrameworkRoot: async () => state.root }));
vi.mock('../../../../src/packages/registry.js', () => ({ refreshAllPackages: async () => [] }));
vi.mock('../../../../src/cli/handlers/refresh-user-hooks.js', () => ({ refreshUserHooksOrWarn: vi.fn() }));
vi.mock('../../../../src/config/aiwg-config.js', async original => ({
  ...await original<typeof import('../../../../src/config/aiwg-config.js')>(), readAiwgConfig: state.config, writeAiwgConfig: vi.fn(),
}));

import { refreshHandler } from '../../../../src/cli/handlers/refresh.js';

const install = (version: string) => {
  const file = path.join(state.root, 'package.json');
  rmSync(file, { force: true });
  writeFileSync(file, JSON.stringify({ name: 'aiwg', version }));
};
const context = (args: string[]) => ({ args, rawArgs: ['refresh', ...args], cwd: path.join(state.root, 'project'), frameworkRoot: state.root });
let output: string[];
beforeEach(() => {
  state.root = mkdtempSync(path.join(tmpdir(), 'aiwg-refresh-updated-'));
  mkdirSync(path.join(state.root, 'project'));
  install('1.0.0');
  output = [];
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...line) => { output.push(line.join(' ')); });
  state.run.mockReset().mockResolvedValue({ exitCode: 0 });
  state.use.mockReset().mockResolvedValue({ exitCode: 0 });
  state.config.mockReset().mockResolvedValue({ providers: ['claude'], installed: { sdlc: { version: '1.0.0', deployedTo: { claude: {} } } } });
});
afterEach(() => { vi.restoreAllMocks(); rmSync(state.root, { recursive: true, force: true }); });

describe('refresh after a package update', () => {
  it('re-deploys from a new process and deploys nothing itself', async () => {
    state.run.mockImplementation(async (script: string) => {
      if (script === 'tools/cli/update.mjs') install('1.0.1');
      return { exitCode: 0 };
    });
    const result = await refreshHandler.execute(context(['--provider', 'claude', '--channel', 'stable']));
    expect(result.exitCode).toBe(0);
    expect(state.run.mock.calls.at(-1)).toEqual(['bin/aiwg.mjs', ['refresh', '--skip-update', '--provider', 'claude']]);
    expect(state.use).not.toHaveBeenCalled();
  });

  it('continues in this process when the package did not change', async () => {
    await refreshHandler.execute(context(['--provider', 'claude']));
    expect(state.run.mock.calls.map(([script]) => script)).not.toContain('bin/aiwg.mjs');
    expect(state.use).toHaveBeenCalled();
  });
});

describe('refresh with a failed re-deploy', () => {
  beforeEach(() => state.use.mockResolvedValue({ exitCode: 1, message: 'broken' }));

  it('says it is incomplete', async () => {
    const result = await refreshHandler.execute(context(['--provider', 'claude', '--skip-update']));
    expect(result.exitCode).toBe(1);
    expect(output.join('\n')).toContain('Refresh incomplete');
    expect(output.join('\n')).not.toContain('Refresh complete');
  });

  it('reports it in quiet JSON', async () => {
    await refreshHandler.execute(context(['--provider', 'claude', '--skip-update', '--quiet']));
    const report = JSON.parse(output.find(line => line.startsWith('{'))!);
    expect(report).toMatchObject({ status: 'refreshed-with-deployment-failure', deploymentFailures: ['sdlc'] });
  });
});
