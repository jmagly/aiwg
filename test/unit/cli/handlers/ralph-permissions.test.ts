// Verify permission election survives the CLI and detached launch/resume boundaries.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildArgs, launchExternalRalph, loadLauncherRegistry, resumeLoop } from '../../../../src/cli/handlers/ralph-launcher.js';
import { parseArgs } from '../../../../tools/ralph-external/index.mjs';
import { loopStartupProvider } from '../../../../tools/ralph-external/lib/loop-permissions.mjs';
import { StateManager } from '../../../../tools/ralph-external/state-manager.mjs';

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('child_process', () => ({ spawn: mocks.spawn }));
vi.mock('../../../../src/config/aiwg-config.js', async original => ({
  ...await original<typeof import('../../../../src/config/aiwg-config.js')>(), readAiwgConfig: vi.fn(async () => null),
}));
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ralph-launch-permissions-'));
  mkdirSync(join(root, 'tools/ralph-external'), { recursive: true });
  writeFileSync(join(root, 'tools/ralph-external/index.mjs'), '// fake orchestrator');
  mocks.spawn.mockReset().mockReturnValue({ pid: 12345, unref: vi.fn() });
  vi.stubEnv('RALPH_LOOP_ID', undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });
const options = { objective: 'synthetic', completionCriteria: 'synthetic', provider: 'codex', loopId: 'ralph-synthetic-00000000' };

describe('#4977 CLI permission propagation', () => {
  it.each([false, true])('uses the same parsed election for inline and detached starts: %s', async dangerous => {
    const argv = buildArgs({ ...options, dangerous });
    const inline = parseArgs(argv);
    expect(inline.dangerous).toBe(dangerous);
    expect(loopStartupProvider(root, inline)).toBe('codex');
    await launchExternalRalph(root, root, { ...options, dangerous });
    expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith('node', [join(root, 'tools/ralph-external/index.mjs'), ...argv], expect.any(Object));
    const env = mocks.spawn.mock.calls[0][2].env;
    expect(env).not.toHaveProperty('RALPH_DANGEROUS');
    expect(env).not.toHaveProperty('RALPH_DANGEROUS_FLAG');
    expect(loadLauncherRegistry(root).loops[options.loopId].dangerous).toBe(dangerous);
  });
  it('rejects unsupported dangerous launches before spawning a process', async () => {
    await expect(launchExternalRalph(root, root, { ...options, provider: 'opencode', dangerous: true }))
      .rejects.toThrow(/--dangerous is unsupported for opencode/);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
  it('requires explicit reauthorization on detached resume and preserves the provider for inline resume', async () => {
    await launchExternalRalph(root, root, { ...options, dangerous: true });
    mocks.spawn.mockClear();
    const manager = new StateManager(root);
    manager.setStateDir(join(root, '.aiwg/ralph-external/loops', options.loopId));
    manager.initialize({ provider: 'codex', dangerous: true });
    await expect(resumeLoop(root, root, options.loopId)).rejects.toThrow(/Earlier run used --dangerous.*again/);
    expect(mocks.spawn).not.toHaveBeenCalled();
    vi.stubEnv('RALPH_LOOP_ID', options.loopId);
    expect(() => loopStartupProvider(root, parseArgs(['--resume']))).toThrow(/Earlier run used --dangerous/);
    expect(loopStartupProvider(root, parseArgs(['--resume', '--dangerous']))).toBe('codex');
    await resumeLoop(root, root, options.loopId, { dangerous: true });
    expect(mocks.spawn.mock.calls[0][1]).toEqual([join(root, 'tools/ralph-external/index.mjs'), '--resume', '--dangerous']);
    expect(loadLauncherRegistry(root).loops[options.loopId].dangerous).toBe(true);
    expect(JSON.parse(readFileSync(manager.statePath, 'utf8')).config.dangerous).toBe(true);
  });
});
