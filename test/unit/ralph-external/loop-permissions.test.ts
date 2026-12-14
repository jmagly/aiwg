// Cover every registered loop adapter and the recorded native launch election.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProvider, ensureProvidersRegistered, listProviders } from '../../../tools/ralph-external/lib/provider-adapter.mjs';
import { configureLoopPermissions, RALPH_PERMISSION_HELP } from '../../../tools/ralph-external/lib/loop-permissions.mjs';
import { SessionLauncher } from '../../../tools/ralph-external/session-launcher.mjs';
import { launchRalphCycle } from '../../../tools/ralph-external/lib/ralph-cycle-launch.mjs';
import { StateManager } from '../../../tools/ralph-external/state-manager.mjs';
import { Orchestrator } from '../../../tools/ralph-external/orchestrator.mjs';
import { ExternalMultiLoopStateManager } from '../../../tools/ralph-external/external-multi-loop-state-manager.mjs';

vi.mock('../../../tools/ralph-external/lib/ralph-delegation.mjs', () => ({
  routeRalphWorker: async () => ({ resolved_model: 'synthetic-model' }), finishRalphTelemetry: async () => {},
}));
await ensureProvidersRegistered();
const providers = listProviders();
const fixture = fileURLToPath(new URL('../../fixtures/ralph-external/permission-cli.mjs', import.meta.url));
const bypass = /dangerously|skip-permissions-unsafe|--yolo|^yolo$/;
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ralph-permissions-'));
  vi.stubEnv('RALPH_LOOP_ID', undefined);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

describe('T-OG-13 external loop permission election', () => {
  it('covers the full builtin registry including aliases', () => {
    expect(providers).toEqual(expect.arrayContaining(['claude', 'codex', 'factory', 'opencode', 'pi', 'omp', 'deepseek-harness', 'dsh', 'muse']));
  });
  it.each(providers)('%s defaults to no bypass for session and analysis', name => {
    const adapter = createProvider(name);
    for (const method of ['buildSessionArgs', 'buildAnalysisArgs']) {
      const args = adapter[method]({ prompt: 'synthetic' });
      expect(args.filter((arg: string) => bypass.test(arg))).toEqual([]);
    }
  });
  it.each(providers)('%s bypass is explicit and never applies to analysis', name => {
    const adapter = createProvider(name);
    if (adapter.loopPermissions.bypass.length) {
      expect(adapter.buildSessionArgs({ prompt: 'synthetic', dangerous: true }))
        .toEqual(expect.arrayContaining([...adapter.loopPermissions.bypass]));
    } else {
      expect(() => adapter.buildSessionArgs({ prompt: 'synthetic', dangerous: true })).toThrow(/--dangerous is unsupported/);
      expect(() => configureLoopPermissions(adapter, { dangerous: true })).toThrow(/no confirmed permission bypass flag/);
    }
    const args = adapter.buildAnalysisArgs({ prompt: 'synthetic', dangerous: true });
    expect(args.filter((arg: string) => bypass.test(arg))).toEqual([]);
    expect(args).toEqual(adapter.buildAnalysisArgs({ prompt: 'synthetic' }));
  });
  it.each([
    ['codex', ['-s', 'workspace-write', '-c', 'approval_policy="never"'], ['-s', 'read-only', '-c', 'approval_policy="never"']],
    ['factory', ['--auto', 'low'], []],
    ['omp', ['--approval-mode', 'write'], ['--approval-mode', 'always-ask', '--no-tools']],
    ['claude', ['--permission-mode', 'dontAsk'], ['--tools', 'Read,Glob,Grep']],
    ['muse', [], ['--disable-write', '--disable-shell']],
  ])('%s uses documented session and analysis controls', (name, session, analysis) => {
    const adapter = createProvider(name as string);
    expect(adapter.buildSessionArgs({ prompt: 'p' })).toEqual(expect.arrayContaining(session as string[]));
    expect(adapter.buildAnalysisArgs({ prompt: 'p', dangerous: true })).toEqual(expect.arrayContaining(analysis as string[]));
    if (name === 'factory') expect(adapter.buildAnalysisArgs({ prompt: 'p', dangerous: true })).not.toContain('--auto');
  });
  it.each(providers)('%s warning and help disclose capability gaps from the same field', name => {
    const adapter = createProvider(name);
    configureLoopPermissions(adapter, {});
    const gaps = adapter.loopPermissions.uncontrolled;
    if (gaps.length) {
      expect(console.log).toHaveBeenCalledExactlyOnceWith(`AIWG cannot enforce approvals for ${adapter.getName()} (${gaps.join(' and ')}); the tool's own settings apply.`);
      expect(RALPH_PERMISSION_HELP).toContain(`${adapter.getName()} (${gaps.join('/')})`);
    } else expect(console.log).not.toHaveBeenCalled();
  });
  it.each(['codex', 'factory'])('%s propagates the recorded election through a real fake-process launch', async name => {
    for (const dangerous of [false, true]) {
      const stateManager = new StateManager(root);
      const state = stateManager.initialize({ provider: name, dangerous, enableCheckpoints: false });
      const adapter = createProvider(name);
      const build = adapter.buildSessionArgs.bind(adapter);
      vi.spyOn(adapter, 'buildSessionArgs').mockImplementation(options => [fixture, ...build(options)]);
      vi.spyOn(adapter, 'getBinary').mockReturnValue(process.execPath);
      const launcher = new SessionLauncher();
      launcher.setProviderAdapter(adapter);
      const owner = { providerAdapter: adapter, stateManager, projectRoot: root,
        sessionLauncher: { launch: options => launcher._launchSession(options) } };
      const result = await launchRalphCycle(owner, state, { prompt: 'synthetic',
        outputPaths: { stdout: join(root, 'out'), stderr: join(root, 'err') }, iterationDir: root, timeoutMs: 5000 });
      expect(result.exitCode).toBe(0);
      const captured = JSON.parse(result.stdoutBuffer).argv;
      expect(captured.some((arg: string) => bypass.test(arg))).toBe(dangerous);
      expect(stateManager.load().config.dangerous).toBe(dangerous);
      const record = JSON.parse(readFileSync(join(root, 'session-attempt.json'), 'utf8'));
      expect(record.permissions).toEqual({ dangerous, args: adapter.loopPermissionArgs({ dangerous }) });
    }
  });
  it('persists the election through execute and refuses implicit dangerous resume before launch', async () => {
    const owner = new Orchestrator(root);
    const run = vi.spyOn(owner, 'runLoop').mockResolvedValue({ success: true, iterations: 0 });
    const register = vi.spyOn(ExternalMultiLoopStateManager.prototype, 'createLoop');
    await owner.execute({ objective: 'synthetic', completionCriteria: 'synthetic', provider: 'codex', dangerous: true,
      enableSnapshots: false, enableCheckpoints: false, crossTask: false, enableAnalytics: false,
      enableBestOutput: false, enableEarlyStopping: false, enablePIDControl: false, enableOverseer: false,
      enableSemanticMemory: false, enableClaudeIntelligence: false });
    expect(register.mock.calls[0][0].dangerous).toBe(true);
    expect(owner.stateManager.load().config.dangerous).toBe(true);
    expect(owner.multiLoopManager.getLoop(owner.registeredLoopId).config.dangerous).toBe(true);
    await expect(owner.resume()).rejects.toThrow(/Earlier run used --dangerous.*again/);
    expect(run).toHaveBeenCalledTimes(1);
    await owner.resume({ dangerous: true });
    expect(run).toHaveBeenCalledTimes(2);
    expect(owner.stateManager.load().config.dangerous).toBe(true);
  });
  it.each(['claude', 'factory', 'omp', 'opencode', 'pi', 'deepseek-harness'])('%s-direct keeps the permissions of its base tool', async name => {
    const module = await import(`../../../tools/ralph-external/lib/${name}-adapter.mjs`);
    let direct: any;
    module.register((id: string, create: () => unknown) => { if (id === `${name}-direct`) direct = create(); });
    expect(direct.getName()).toBe(`${name}-direct`);
    const base = createProvider(name);
    expect(direct.loopPermissions).toEqual(base.loopPermissions);
    for (const analysis of [false, true]) expect(direct.loopPermissionArgs({}, analysis)).toEqual(base.loopPermissionArgs({}, analysis));
  });

  it('keeps every bypass flag in the shared permission profile (#4977)', () => {
    const folder = fileURLToPath(new URL('../../../tools/ralph-external', import.meta.url));
    const passed = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.mjs'))
      .filter(file => /['"](--dangerously-[\w-]+|--skip-permissions-unsafe|--yolo)['"]/.test(readFileSync(join(folder, file), 'utf8')
        .replace(/^const \w+_BANNED_\w+ = .*$/gm, '')));
    expect(passed).toEqual([]);
  });

  it('legacy Claude argument builder also requires the explicit election', () => {
    const launcher = new SessionLauncher();
    expect(launcher.buildArgs({ prompt: 'p', sessionId: 'synthetic' })).not.toContain('--dangerously-skip-permissions');
    expect(launcher.buildArgs({ prompt: 'p', sessionId: 'synthetic', dangerous: true })).toContain('--dangerously-skip-permissions');
  });
});
