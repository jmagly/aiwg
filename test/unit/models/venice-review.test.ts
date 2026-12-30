// Synthetic evidence only. No Pi process, credentials or Venice calls.
import { fixture, reviewDriver, flash, kimi, example } from '../../fixtures/venice-review.js';
import { fixtureJson } from '../../conformance/mission-v1/worker-contract-fixtures.js';
import { ConfigLoader } from '../../../src/models/config-loader.js';
import { equivalentWorkerModelKeys, workerModelCap } from '../../../src/models/worker-selection-policy.js';
import { SessionLauncher } from '../../../tools/ralph-external/session-launcher.mjs';
import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWorkerCommandArgs, prepareWorkerInvocation, resolveWorkerEffectiveHealth, resolveWorkerInvocation } from '../../../src/serve/worker-invocation.js';
import { assertWorkerSelectionAllowed, loadProviderModelCatalog,
  parseProviderModelCatalog, workerModelKey } from '../../../src/models/provider-policy.js';
import { discoverPiModels, selectRoleModels } from '../../../src/models/model-discovery.js';
import { resolveWorkerPlan } from '../../../src/models/worker-plan.js';
import { validateEvalContract } from '../../../tools/eval/src/contracts.js';
import { observeCli } from '../../../tools/eval/src/judge-cli-observation.js';
import type { Observation } from '../../../tools/eval/src/judge-types.js';

const authority = { premiumAuthorized: true, maxAutoTier: 3 } as const;

describe('Pi Venice review policy', () => {
  it('keeps raw public facts separate from Pi discovery and validates the new catalog entries', () => {
    const catalog = structuredClone(loadProviderModelCatalog());
    const models = catalog.providers.pi!.reviewModels!;
    expect(models.map(m => [m.id, m.tier, m.rank])).toEqual([[kimi, 'premium', 1], [flash, 'standard', 2]]);
    for (const model of models) {
      expect(model).toMatchObject({ status: 'unverified', observed: false, scores: null,
        billing: 'per-token', fetchedAt: '2026-12-29', sourceUrl: 'https://api.venice.ai/api/v1/models?type=all' });
      expect(model.scoreNote).toMatch(/no source/i);
      expect(model.snapshot.model_spec).toMatchObject({ uncensored: true, maxCompletionTokens: 131072,
        availableContextTokens: 1000000, capabilities: { defaultReasoningEffort: 'high' } });
    }
    expect(models[1].snapshot.model_spec.pricing).toMatchObject({
      input: { usd: 0.075 }, cache_input: { usd: 0.00375 }, output: { usd: 0.3 } });
    models[1].rank = 0;
    expect(() => parseProviderModelCatalog(catalog)).toThrow();
  });

  it('recognizes an actual listing without turning Flash into an efficiency default', async () => {
    const found = await discoverPiModels('fixture', async (_, args) => ({ exitCode: 0, stderr: '',
      stdout: args.includes('--version') ? 'fixture' : 'provider  model\nvenice  ' + flash.split('/')[1] }));
    expect(found.models).toEqual([{ id: flash, apiModelId: flash, llmProvider: 'venice' }]);
    expect(selectRoleModels(found.models)).toEqual({});
  });

  it.each(['judge', 'cross-check', 'impartial-review'])('resolves %s to Flash without premium authority', role => {
    const { request, snapshot } = fixture(role);
    const plan = resolveWorkerPlan(snapshot, { ...request, role });
    expect(plan.selected, JSON.stringify([plan.diagnostics, plan.exclusions])).toMatchObject({
      cli: 'pi', inferenceProvider: 'venice', model: flash, billing: 'per-token', usageLogRequired: true, reviewRank: 2 });
    expect(plan.eligible).toHaveLength(1);
  });

  it.each(['cost-effective', 'balanced', 'quality'] as const)('preserves the adjacent ranks under %s', strategy => {
    const { request, snapshot, policy, group } = fixture();
    policy.strategy = strategy;
    group.members![1].priority = 1;
    const plan = resolveWorkerPlan(snapshot, { ...request, authority });
    expect(plan.eligible.map(t => t.model)).toEqual([kimi, flash]);
    expect(plan.selected).toMatchObject({ model: kimi, reviewRank: 1, billing: 'per-token', usageLogRequired: true });
    expect(resolveWorkerPlan(snapshot, { ...request, authority, model: flash }).selected?.model).toBe(flash);
  });

  it.each([undefined, 'restricted-a', 'restricted-b', 'unrecognized'])('rejects both models for %s at resolution and dispatch', dataClass => {
    const { request, snapshot, rows, policy } = fixture();
    for (const row of rows) row.worker!.dataUse.processing = 'local';
    const plan = resolveWorkerPlan(snapshot, { ...request, authority, dataClass });
    expect(plan.eligible).toEqual([]);
    expect(plan.exclusions).toHaveLength(2);
    for (const exclusion of plan.exclusions) expect(exclusion.diagnostics.some(d => d.code === 'OG_DATA_POLICY')).toBe(true);
    for (const row of rows) {
      expect(() => assertWorkerSelectionAllowed({ inferenceProvider: 'venice', model: row.id,
        effort: { support: 'explicit', value: 'high' } }, { policy, role: 'judge', dataClass,
        projectDataClasses: snapshot.models.projectDataClasses, modelObservation: row.worker, now: Date.parse(request.now) }))
        .toThrow(/remote|unknown data class/i);
    }
  });

  it.each([{ projectDataClasses: undefined }, { projectDataClasses: [] }])('rejects a known remote class with project declarations %j', ({ projectDataClasses }) => {
    const { request, snapshot, rows, policy } = fixture();
    snapshot.models.projectDataClasses = projectDataClasses;
    const plan = resolveWorkerPlan(snapshot, { ...request, authority });
    expect(plan.eligible).toEqual([]);
    expect(plan.exclusions).toHaveLength(2);
    for (const exclusion of plan.exclusions) {
      expect(exclusion.diagnostics).toContainEqual(expect.objectContaining({
        code: 'OG_DATA_POLICY', pointer: '/request/dataClass', message: expect.stringMatching(/project data class/),
      }));
    }
    for (const row of rows) {
      expect(() => assertWorkerSelectionAllowed({ inferenceProvider: 'venice', model: row.id,
        effort: { support: 'explicit', value: 'high' } }, { policy, role: 'judge', dataClass: request.dataClass,
        projectDataClasses, modelObservation: row.worker, now: Date.parse(request.now) })).toThrow(/project data class/);
    }
  });

  it('applies the data class from plain CLI briefs before any driver is used', async () => {
    const { request, snapshot } = fixture();
    const root = await mkdtemp(join(tmpdir(), 'review-class-'));
    try {
      const brief = join(root, 'brief.txt');
      await writeFile(brief, 'synthetic review');
      const args = parseWorkerCommandArgs(['--role', 'judge', '--task', 'judge', '--group', 'venice-review',
        '--data-class', 'restricted-a', '--brief', brief, '--workdir', root, '--final-output', join(root, 'out.json')]);
      const plan = await resolveWorkerInvocation(snapshot, args, {}, request.now);
      expect(plan.selected).toBeNull();
      expect(plan.exclusions.filter(e => e.diagnostics.some(d => d.code === 'OG_DATA_POLICY'))).toHaveLength(2);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('requires project approval even for a remote class inherited from user defaults', async () => {
    const { snapshot, request, rows } = fixture();
    const root = await mkdtemp(join(tmpdir(), 'review-config-'));
    vi.stubEnv('AIWG_CONFIG', join(root, 'user'));
    try {
      await mkdir(join(root, 'user'));
      await writeFile(join(root, 'user', 'models.json'), JSON.stringify({
        defaults: { workerSelection: { dataClasses: { inherited: {} } } },
      }));
      await writeFile(join(root, 'models.json'), JSON.stringify({ defaults: example.defaults }));
      const loader = new ConfigLoader(root);
      snapshot.models = await loader.load(snapshot.config.parallelism);
      snapshot.modelDigests = loader.getInputDigests()!;
      expect(snapshot.models.projectDataClasses).toContain('review-approved');
      const policy = snapshot.models.defaults.workerSelection!;
      expect(policy.dataClasses).toHaveProperty('inherited');
      expect(resolveWorkerPlan(snapshot, request).selected?.model).toBe(flash);
      expect(resolveWorkerPlan(snapshot, { ...request, dataClass: 'inherited', authority }).eligible).toEqual([]);
      expect(() => assertWorkerSelectionAllowed({ inferenceProvider: 'venice', model: flash, effort: { support: 'explicit', value: 'high' } },
        { policy, projectDataClasses: snapshot.models.projectDataClasses, role: 'judge', dataClass: 'inherited',
          modelObservation: rows[1].worker, now: Date.parse(request.now) })).toThrow(/project data class/);
    } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
  });

  it('rejects a CLI label conflicting with the structured brief', async () => {
    const { snapshot, request } = fixture();
    const root = await mkdtemp(join(tmpdir(), 'review-conflict-'));
    try {
      const brief = fixtureJson('mission-vectors.json').find((v: any) => v.id === 'direct-brief-no-lease').value;
      Object.assign(brief.intent, { role: 'reasoning', taskClass: 'judge', group: 'venice-review', dataClass: 'restricted-a' });
      brief.workspace.path = root;
      brief.output.resultPath = join(root, 'out.json');
      const file = join(root, 'brief.json');
      await writeFile(file, JSON.stringify(brief));
      const args = parseWorkerCommandArgs(['--role', 'judge', '--task', 'judge', '--group', 'venice-review',
        '--data-class', 'review-approved', '--brief', file, '--workdir', root, '--final-output', brief.output.resultPath]);
      const plan = await resolveWorkerInvocation(snapshot, args, {}, request.now);
      expect(plan.invocation).toBeUndefined();
      expect(plan.diagnostics).toContainEqual(expect.objectContaining({ code: 'OG_DATA_POLICY', pointer: '/request/brief' }));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('matches both key forms for denials, revocations, ceilings and health overrides', () => {
    const { snapshot, request, policy, rows, group } = fixture();
    const exact = workerModelKey('venice', flash);
    expect(equivalentWorkerModelKeys(flash)).toEqual([flash, exact]);
    expect(equivalentWorkerModelKeys(exact)).toEqual([exact, flash]);
    expect(equivalentWorkerModelKeys('gateway/venice%2Fflash')).toEqual(['gateway/venice%2Fflash']);
    policy.guards!.deniedModels = [exact];
    expect(() => assertWorkerSelectionAllowed({ inferenceProvider: 'venice', model: flash.split('/')[1],
      effort: { support: 'explicit', value: 'high' } }, { policy, role: 'judge', dataClass: request.dataClass,
      projectDataClasses: snapshot.models.projectDataClasses, modelObservation: rows[1].worker, now: Date.parse(request.now) }))
      .toThrow(/denied model/);
    policy.guards!.deniedModels = [];
    snapshot.constraints = { revokedModels: [flash] };
    expect(resolveWorkerPlan(snapshot, request).selected).toBeNull();
    snapshot.constraints = {};
    group.maxParallel = 4;
    const modelCaps = { [flash]: 2, [exact]: 3 };
    snapshot.config.parallelism!.admission = { modelCaps };
    expect(workerModelCap(modelCaps, flash)).toBe(2);
    expect(resolveWorkerPlan(snapshot, request).selected?.effectiveMaxParallel).toBe(2);
    const health = resolveWorkerEffectiveHealth({ modelScale: { [flash]: 3 }, modelStartupSeconds: { [flash]: 45 } },
      { modelKey: exact, role: 'reasoning', effort: 'high', profileRef: 'fixture-shell', wallSeconds: 900, stepEnforcement: 'unavailable' });
    expect(health).toMatchObject({ scale: 3, startupSeconds: 45 });
    expect(health.origins?.startupSeconds[0]).toContain('venice~1deepseek');
  });

  it('refuses disabled receipts, mismatched adapters and bare API ID denials', () => {
    const { request, snapshot, policy, group } = fixture();
    policy.guards!.deniedModels = [flash];
    expect(resolveWorkerPlan(snapshot, request).selected).toBeNull();
    policy.guards!.deniedModels = [];
    group.execution!.receipts = 'off';
    expect(resolveWorkerPlan(snapshot, { ...request, authority }).selected).toBeNull();
    group.execution!.receipts = 'optional';
    expect(resolveWorkerPlan(snapshot, request).selected?.permissions.receipts).toBe('required');
    snapshot.registry.providers.pi!.workerAdapter!.provider = 'other';
    expect(resolveWorkerPlan(snapshot, { ...request, authority }).selected).toBeNull();
  });

  it('honors project restrictions, denials, and unavailability even with an exact model pin', () => {
    const { request, snapshot, policy, rows } = fixture();
    policy.guards!.deniedModels = [workerModelKey('venice', kimi)];
    expect(resolveWorkerPlan(snapshot, { ...request, authority }).selected?.model).toBe(flash);
    policy.dataPolicy!.allowedProcessing = ['local'];
    expect(resolveWorkerPlan(snapshot, { ...request, model: flash }).selected).toBeNull();
    policy.dataPolicy!.allowedProcessing = ['remote'];
    delete rows[1].worker;
    expect(resolveWorkerPlan(snapshot, { ...request, model: flash }).selected).toBeNull();
  });

  it('does not authorize an unregistered sibling or the base role', () => {
    const { request, snapshot, rows, group } = fixture();
    expect(resolveWorkerPlan(snapshot, { ...request, authority, taskClass: undefined, role: 'reasoning' }).selected).toBeNull();
    group.members![1].model = rows[1].id = rows[1].apiModelId = flash.replace('-unrestricted', '');
    expect(resolveWorkerPlan(snapshot, request).selected).toBeNull();
  });

  it.each([['anthropic', 'other'], ['proxy', 'anthropic/claude-sonnet'], ['proxy', 'claude-opus'],
    ['cursor', 'sonnet-4.5'], ['cursor', 'opus-4.6'], ['cursor', 'haiku'], ['gateway', 'claudeCode']])(
    'excludes %s/%s with an empty deny list', (provider, model) => {
      const { request, snapshot, rows, group } = fixture();
      group.members![0].model = rows[0].id = rows[0].apiModelId = model;
      rows[0].llmProvider = provider;
      const plan = resolveWorkerPlan(snapshot, { ...request, authority });
      expect(plan.eligible.map(t => t.model)).toEqual([flash]);
      expect(plan.exclusions[0].diagnostics[0].message).toMatch(/Anthropic/);
    });

  it.each(['adapter', 'family'])('excludes a Claude %s at resolution and dispatch', source => {
    const { request, snapshot, rows, policy, group } = fixture();
    group.members![1].model = rows[1].id = rows[1].apiModelId = 'gateway/model';
    rows[1].llmProvider = 'gateway';
    const adapter = snapshot.registry.providers.pi!.workerAdapter!;
    if (source === 'adapter') adapter.provider = 'claude';
    else rows[1].worker!.family = 'claude';
    const selected = { inferenceProvider: 'gateway', model: 'gateway/model', effort: { support: 'explicit', value: 'high' } };
    const context = { policy, modelObservation: rows[1].worker, now: Date.parse(request.now), adapter };
    expect(resolveWorkerPlan(snapshot, request).selected).toBeNull();
    // Isolate task-based exclusion from the dedicated group and alias checks.
    snapshot.config.parallelism!.groups!.general = structuredClone(group);
    policy.roleGuidance!.reasoning.groups.push('general');
    const other = { ...request, group: 'general', taskClass: 'architecture' };
    expect(resolveWorkerPlan(snapshot, other).selected?.model).toBe(selected.model);
    for (const task of ['review', 'judge', 'cross-check', 'impartial-review']) {
      policy.taskClasses![task] = 'reasoning';
      const plan = resolveWorkerPlan(snapshot, { ...other, taskClass: task });
      expect(plan.selected, task).toBeNull();
      expect(plan.exclusions.some(e => e.diagnostics.some(d => d.message.includes('Anthropic'))), task).toBe(true);
      expect(() => assertWorkerSelectionAllowed(selected, { ...context, role: 'reasoning', task })).toThrow(/Anthropic/);
    }
    expect(resolveWorkerPlan(snapshot, { ...other, reviewTask: true }).selected).toBeNull();
    expect(() => assertWorkerSelectionAllowed(selected, { ...context, role: 'judge' })).toThrow(/Anthropic/);
    expect(() => assertWorkerSelectionAllowed(selected, { ...context, role: 'reasoning', task: 'architecture' })).not.toThrow();
  });

  it('uses other eligible workers before paid reviews under quality and allows them without labels', () => {
    const { request, snapshot, rows, group, policy } = fixture();
    policy.strategy = 'quality';
    group.members![1].model = rows[1].id = rows[1].apiModelId = 'other/reviewer';
    rows[1].llmProvider = 'other';
    expect(resolveWorkerPlan(snapshot, { ...request, authority }).eligible.map(t => t.model)).toEqual(['other/reviewer', kimi]);
    expect(resolveWorkerPlan(snapshot, { ...request, authority, dataClass: undefined }).eligible.map(t => t.model)).toEqual(['other/reviewer']);
  });

  it('rejects MCP transport for both models during resolution', () => {
    const { snapshot, request, group } = fixture();
    group.execution!.transport = 'mcp';
    const plan = resolveWorkerPlan(snapshot, { ...request, authority, transport: 'mcp' });
    expect(plan.eligible).toEqual([]);
    expect(plan.exclusions.filter(e => e.diagnostics.some(d => d.message.includes('Pi shell')))).toHaveLength(2);
  });

  it.each([true, false])('rechecks Pi and stops on invocation.json failure (recovery %s)', async recovery => {
    const f = fixture();
    const root = await mkdtemp(join(tmpdir(), 'review-receipt-'));
    vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
    try {
      const workdir = join(root, 'work');
      await mkdir(workdir);
      const request = { workdir, brief: join(root, 'brief.txt'), final_output: join(root, 'out.json'),
        group: 'venice-review', role: 'judge', task: 'judge', dataClass: 'review-approved' };
      await writeFile(request.brief, 'synthetic review');
      const drivers = { pi: reviewDriver(f) };
      const plan = await resolveWorkerInvocation(f.snapshot, request, drivers, f.request.now);
      expect(plan.invocation, JSON.stringify(plan.diagnostics)).toBeDefined();
      const qualification = { ...drivers.pi.qualification, policy: plan.policy, role: request.role, dataClass: request.dataClass,
        projectDataClasses: f.snapshot.models.projectDataClasses,
        modelObservation: f.rows[1].worker, now: Date.parse(f.request.now), permissions: plan.selected!.permissions };
      await expect(prepareWorkerInvocation(plan.invocation!, { ...qualification, projectDataClasses: undefined }))
        .rejects.toThrow(/project data class/);
      await expect(prepareWorkerInvocation(plan.invocation!, { ...qualification, permissions: { receipts: 'optional' } }))
        .rejects.toThrow(/mandatory usage receipts/);
      for (const provider of ['other', 'claudeCode']) {
        await expect(prepareWorkerInvocation(plan.invocation!, { ...qualification, adapter: { ...qualification.adapter, provider } }))
          .rejects.toThrow(provider === 'other' ? /Pi shell/ : /Anthropic/);
      }
      const invocationPath = join(root, 'plan.json');
      await writeFile(invocationPath, JSON.stringify(plan));
      const launchIsolated = vi.fn();
      const publishRecord = vi.fn(async (_dir, name, _value) => {
        if (name === 'invocation.json') throw new Error('synthetic invocation.json write failure');
      });
      await expect(new SessionLauncher().launchWorker({ invocationPath, runDir: join(root, 'run'),
        inputs: { snapshot: f.snapshot, drivers }, now: f.request.now, ...(recovery ? {} : { scopedBreaker: null }),
        checkDispatch: () => ({ enabled: true, ok: true, failures: [] }),
        isolation: { mode: 'degraded', reason: 'synthetic' }, allowDegraded: true, publishRecord, launchIsolated }))
        .rejects.toThrow(/synthetic invocation.json write failure/);
      expect(publishRecord.mock.calls[0][2].usage).toMatchObject({ model: flash, billing: 'per-token', event: 'dispatch-attempt' });
      expect(launchIsolated).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
  });

  it('accepts the eval judge group and requires a settled Pi stream', async () => {
    const config = { id: 'review', transport: 'cli', group: 'venice-review', role: 'judge', task: 'judge' } as const;
    expect(() => validateEvalContract('JudgeConfiguration', config)).toThrow(/dataClass/);
    validateEvalContract('JudgeConfiguration', { ...config, dataClass: 'review-approved' });
    const stream = JSON.stringify({ type: 'agent_end', messages: [{ role: 'assistant', text: 'answer' }] });
    const result = { content: '', flags: [] } as unknown as Observation;
    await observeCli(config, stream + '\n{"type":"agent_settled"}', result);
    expect(result.content).toBe('answer');
    await observeCli(config, stream, result);
    expect(result.status).toBe('provider-error');
  });
});
