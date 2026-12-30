// Synthetic qualification isolates model restrictions from the bundled health-only status.
import { describe, expect, it } from 'vitest';
import { antigravityWorkerModel } from '../../../src/models/antigravity-worker-model.js';
import { assertWorkerSelectionAllowed } from '../../../src/models/provider-policy.js';
import { resolveWorkerPlan } from '../../../src/models/resolver.js';
import { workerResolutionFixture } from '../../fixtures/worker-resolution.js';

function fixture(model: string, apiModelId = model, inferenceProvider = 'google',
  { effort, requireExactModel = false, deniedModels = [] }: {
    effort?: string; requireExactModel?: boolean; deniedModels?: string[];
  } = {}) {
  const { snapshot, request } = workerResolutionFixture();
  // Use a named installation so policy must follow the resolved adapter, not the CLI key.
  const parallelism = snapshot.config.parallelism!;
  parallelism.clis = { codex: { adapter: 'providers:antigravity', accountScope: 'synthetic', quotaScope: 'test' } };
  const adapter = structuredClone(snapshot.registry.providers.codex.workerAdapter!);
  adapter.provider = 'antigravity';
  snapshot.registry.providers.antigravity.workerAdapter = adapter;
  const group = parallelism.groups!.workers;
  group.members = [{ ...group.members[0], model }];
  group.fallback = [];
  const discovery = snapshot.catalog.discovery!.instances!.codex;
  discovery.provider = 'antigravity';
  const row = discovery.models[0];
  Object.assign(row, { id: model, apiModelId, llmProvider: inferenceProvider });
  const policy = snapshot.models.defaults.workerSelection!;
  policy.guards = { ...policy.guards, requireExactModel, deniedModels };
  const cliVersion = '1.6.5';
  discovery.runtimeVersion = snapshot.installations.codex.cliVersion = row.worker!.runtimeVersion = cliVersion;
  const profile = adapter.invocationProfiles!['fixture-shell'];
  adapter.supportedVersions = profile.supportedVersions = snapshot.registry.providers.antigravity.workerHealthAdapter!.supportedVersions;
  const checkDispatch = () => assertWorkerSelectionAllowed({
    inferenceProvider, model, effort: { support: 'explicit', value: effort ?? 'medium' },
  }, { adapter: { provider: 'antigravity' }, cliVersion, policy, role: 'coding',
    now: Date.parse(request.now), modelObservation: row.worker });
  return { plan: resolveWorkerPlan(snapshot, { ...request, effort }), checkDispatch };
}

describe('Antigravity worker selection', () => {
  const gemini = 'gemini-4-neon-medium';
  it.each([
    ['1.5.9', 'gemini-4-neon', 'medium', null],
    ['1.5.10', 'gemini-4-argon', 'high', 'gemini-4-argon-high'],
    ['1.5.10', 'gemini-4-carbon', 'high', null],
    ['1.5.10', 'gemini-helium', 'high', null],
    ['1.6.0', 'gemini-4-argon', 'high', null],
    ['1.6.5', 'gemini-4-carbon', 'high', 'gemini-4-carbon-high'],
    ['1.6.5', 'gemini-4-carbon', 'xhigh', null],
    ['1.6.5', 'gemini-4-carbon-xhigh', 'low', null],
    ['1.7.0', 'gemini-4-neon', 'medium', null],
  ] as const)('checks agy %s support for %s at %s effort', (version, model, effort, expected) => {
    expect(antigravityWorkerModel(model, effort, version)).toBe(expected);
  });

  it('allows an otherwise qualified Gemini route', () => {
    const { plan, checkDispatch } = fixture(gemini);
    expect(plan.selected?.model, JSON.stringify([...plan.diagnostics, ...plan.exclusions])).toBe(gemini);
    expect(checkDispatch).not.toThrow();
  });
  it('refuses an allowed pin when the requested effort would render a denied selector', () => {
    const model = 'gemini-helium-high';
    const guards = { requireExactModel: true, deniedModels: ['google/gemini-helium-medium'] };
    const allowed = fixture(model, model, 'google', { ...guards, effort: 'high' });
    expect(allowed.plan.selected?.model).toBe(model);
    expect(allowed.checkDispatch).not.toThrow();

    const { plan, checkDispatch } = fixture(model, model, 'google', { ...guards, effort: 'medium' });
    expect(plan.selected).toBeNull();
    expect(plan.exclusions.flatMap(e => e.diagnostics)).toContainEqual(expect.objectContaining({
      code: 'OG_MODEL_UNAPPROVED', message: expect.stringContaining('Antigravity'),
    }));
    expect(checkDispatch).toThrow(/Antigravity/);
  });
  it('requires the full rendered ID in both the configuration and observation even without exact pins', () => {
    const bare = fixture('gemini-4-neon');
    expect(bare.plan.selected).toBeNull();
    expect(bare.checkDispatch).toThrow(/Antigravity/);
    expect(fixture(gemini, 'gemini-helium-medium').plan.selected).toBeNull();
    expect(fixture(gemini, 'gemini-4-neon-high').plan.selected).toBeNull();
  });
  for (const family of ['opus', 'sonnet']) {
    it.each(['low', 'medium', 'high'])(`blocks agy Claude ${family} %s even with permissive project guards`, effort => {
      const { plan, checkDispatch } = fixture(`claude-${family}-5-5-${effort}`);
      expect(plan.selected).toBeNull();
      expect(plan.exclusions.flatMap(e => e.diagnostics)).toContainEqual(expect.objectContaining({
        code: 'OG_MODEL_UNAPPROVED', message: expect.stringContaining('Antigravity'),
      }));
      expect(checkDispatch).toThrow(/Antigravity/);
    });
  }
  it('checks both identifiers when exact pin matching is disabled', () => {
    expect(fixture(gemini, 'claude-future').plan.selected).toBeNull();
    expect(fixture('claude-future', gemini).plan.selected).toBeNull();
  });
  it('rejects Anthropic inference behind a Gemini alias', () => {
    const { plan, checkDispatch } = fixture(gemini, gemini, 'anthropic');
    expect(plan.selected).toBeNull();
    expect(checkDispatch).toThrow(/Antigravity/);
  });
});
