// Native Ralph cycles resolve models before the provider launch seam, without model calls.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routingReport } from '../../../src/cost/routing-report.js';
import * as storage from '../../../src/storage/index.js';
import * as selection from '../../../src/models/delegation.js';
import { launchRalphCycle } from '../../../tools/ralph-external/lib/ralph-cycle-launch.mjs';
import { finishRalphTelemetry, markRalphResultUsed, routeRalphWorker } from '../../../tools/ralph-external/lib/ralph-delegation.mjs';
import { classifySessionAttempt } from '../../../tools/ralph-external/lib/session-attempt.mjs';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'ralph-tier-')); vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src'); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
function fixture(model?: string) {
  const adapter = { getName: () => 'claude', hasCapability: () => false, mapModel: (value: string) => value,
    observeHealthEvent: () => undefined, classifySessionAttempt: (input: unknown) => classifySessionAttempt(adapter, input) };
  const launch = vi.fn(async () => ({ exitCode: 0, timedOut: false }));
  const owner = { projectRoot: root, providerAdapter: adapter, stateManager: { save: vi.fn() }, sessionLauncher: { launch } };
  const state = { loopId: 'bounded-worker', objective: 'Implement bounded change', currentIteration: 1,
    config: { model, modelElection: model ? 'user' : undefined, provider: 'claude', enableCheckpoints: false } };
  const options = { prompt: 'bounded assignment', systemPrompt: '', outputPaths: { stdout: join(root, 'stdout'), stderr: join(root, 'stderr') }, iterationDir: root, timeoutMs: 1000 };
  return { owner, state, options, launch };
}
describe('T-OG-08 Ralph native tier resolution', () => {
  it('preserves a native launcher result and its original error when the activity adapter throws', async () => {
    const fail = vi.fn().mockRejectedValue(new Error('private storage failure'));
    vi.spyOn(storage, 'resolveStorage').mockResolvedValue({ read: fail, append: fail, write: fail, list: fail, delete: fail });
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const f = fixture();
    const result = { exitCode: 0, outputTokens: 12 };
    f.launch.mockResolvedValue(result);
    expect(await launchRalphCycle(f.owner, f.state, f.options)).toBe(result);
    const original = new Error('original launcher error');
    f.launch.mockRejectedValue(original);
    await expect(launchRalphCycle(f.owner, f.state, f.options)).rejects.toBe(original);
    expect(fail).toHaveBeenCalled();
  });

  it('keeps legacy session identity unknown and ignores unknown session observations', async () => {
    const f = fixture();
    const legacy = { objective: f.state.objective, config: f.state.config };
    const routing = await routeRalphWorker(f.owner, legacy, root);
    await finishRalphTelemetry(f.owner, legacy, root, routing, { returnedSummaryBytes: 0 });
    expect(routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8')).workers[0]).toMatchObject({ session_id: null, returned_summary_bytes: 0 });
    const log = await readFile(join(root, '.aiwg/activity.log'), 'utf8');
    expect(log).not.toContain('orchestrator-context');
    expect(JSON.parse(await readFile(join(root, 'routing.json'), 'utf8'))).toEqual(routing);
    expect(routing).not.toHaveProperty('telemetry');
    await markRalphResultUsed(f.owner, f.state.loopId);
    expect(await readFile(join(root, '.aiwg/activity.log'), 'utf8')).toBe(log);
  });
  it('retains per-field observations and records analyzer consumption by the same attempt ID', async () => {
    const f = fixture();
    f.launch.mockResolvedValue({ exitCode: 0, inputTokensObserved: true, inputTokens: 7, outputTokensObserved: false, outputTokens: 0, costObserved: true, costUsd: 0, returnedSummaryBytes: 31 } as any);
    await launchRalphCycle(f.owner, f.state, f.options);
    const first = routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8')).workers[0];
    expect(first).toMatchObject({ session_id: 'bounded-worker', input_tokens: 7, output_tokens: null, cost_usd: 0, returned_summary_bytes: 31, result_used: null });
    await markRalphResultUsed(f.owner, f.state.loopId);
    const second = routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8')).workers[0];
    expect(second).toMatchObject({ id: first.id, result_used: true, input_tokens: 7 });
    await markRalphResultUsed(f.owner, 'absent');
  });
  it('records attempts whose launch throws without fabricating measurements', async () => {
    const f = fixture(); f.launch.mockRejectedValue(new Error('fixture launch failure'));
    await expect(launchRalphCycle(f.owner, f.state, f.options)).rejects.toThrow('fixture launch failure');
    expect(routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8')).workers[0]).toMatchObject({ input_tokens: null, output_tokens: null, result_used: null });
  });
  it('launches an uncataloged provider with its default model and records that tier policy did not apply', async () => {
    const f = fixture();
    f.state.config.provider = 'stub';
    await launchRalphCycle(f.owner, f.state, f.options);
    const routing = JSON.parse(await readFile(join(root, 'routing.json'), 'utf8'));
    expect(routing).toMatchObject({ tier_policy: 'unavailable', resolved_tier: null, resolved_model: null });
    expect(routing.warnings[0]).toMatch(/provider stub; launching with the provider default model/);
    expect(f.launch).toHaveBeenCalledWith(expect.objectContaining({ model: null }));
  });
  it('keeps an explicit pin for an uncataloged provider', async () => {
    const f = fixture('custom-model');
    f.state.config.provider = 'stub';
    await launchRalphCycle(f.owner, f.state, f.options);
    const routing = JSON.parse(await readFile(join(root, 'routing.json'), 'utf8'));
    expect(routing).toMatchObject({ tier_policy: 'unavailable', resolved_model: 'custom-model', election: 'user' });
    expect(f.launch).toHaveBeenCalledWith(expect.objectContaining({ model: 'custom-model' }));
  });
  it('still fails the cycle for every other resolver refusal', async () => {
    const f = fixture();
    vi.spyOn(selection, 'resolveDelegation').mockRejectedValue(new Error('Flagship workers require election: user'));
    await expect(launchRalphCycle(f.owner, f.state, f.options)).rejects.toThrow(/Flagship/);
    expect(f.launch).not.toHaveBeenCalled();
  });
  it('asks the resolver, launches the resolved model and persists the common record', async () => {
    const f = fixture();
    const resolve = vi.spyOn(selection, 'resolveDelegation');
    await launchRalphCycle(f.owner, f.state, f.options);
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ orchestrator: 'ralph', model: undefined }));
    const routing = JSON.parse(await readFile(join(root, 'routing.json'), 'utf8'));
    expect(routing).toMatchObject({ requested_tier: null, resolved_tier: 'standard', election: null });
    expect(f.launch).toHaveBeenCalledWith(expect.objectContaining({ model: routing.resolved_model }));
  });
  it('rechecks project ceiling before each native launch', async () => {
    const f = fixture();
    await writeFile(join(root, 'models.json'), JSON.stringify({ defaults: { workerSelection: { maxAutoTier: 'economy' } } }));
    await expect(launchRalphCycle(f.owner, f.state, f.options)).rejects.toThrow(/maxAutoTier/);
    expect(f.launch).not.toHaveBeenCalled();
  });
  it('accepts a flagship only as an explicit user model pin', async () => {
    const f = fixture('claude-fable-5');
    await launchRalphCycle(f.owner, f.state, f.options);
    expect(JSON.parse(await readFile(join(root, 'routing.json'), 'utf8'))).toMatchObject({ election: 'user', resolved_tier: 'flagship' });
  });
  it('does not turn an old saved fallback into a user election on resume', async () => {
    const f = fixture('claude-fable-5');
    f.state.config.modelElection = undefined;
    await expect(launchRalphCycle(f.owner, f.state, f.options)).rejects.toThrow(/Flagship/);
    expect(f.launch).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'adapter provider', adapter: { getName: () => 'codex' }, provider: 'codex', model: /^gpt-/ },
    { name: 'missing adapter', adapter: undefined, provider: 'claude', model: /^claude-/ },
    { name: 'unnamed adapter', adapter: { getName: () => undefined }, provider: 'claude', model: /^claude-/ },
  ])('routes legacy state using the $name fallback and persists its identity', async ({ adapter, provider, model }) => {
    const resolve = vi.spyOn(selection, 'resolveDelegation');
    const state = { objective: 'Resume bounded legacy work', config: {} };
    const routing = await routeRalphWorker({ projectRoot: root, providerAdapter: adapter }, state, root);
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({
      workerId: 'ralph-worker', assignment: state.objective, provider,
    }));
    expect(routing).toMatchObject({ orchestrator: 'ralph', workerId: 'ralph-worker', resolved_tier: 'standard', election: null });
    expect(routing.resolved_model).toMatch(model);
    expect(JSON.parse(await readFile(join(root, 'routing.json'), 'utf8'))).toEqual(routing);
  });
});
