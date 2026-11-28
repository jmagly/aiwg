/** Offline recovery policy audit, assessment and shared render preflight (#4528). */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import { loadConstraintRegistry, resolveEnvironmentConstraints, validateConstraints, renderWithConstraints,
} from '../../../agentic/code/frameworks/cicd-complete/validators/constraints.mjs';
import { createRecoveryValidators } from '../../../agentic/code/frameworks/cicd-complete/validators/recovery.mjs';
import { assessRecoveryBackpressure } from '../../../agentic/code/frameworks/cicd-complete/validators/recovery-backpressure.mjs';

const root = path.resolve(__dirname, '../../..');
const framework = path.join(root, 'agentic/code/frameworks/cicd-complete');
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const fixture = (name: string) => read(path.join(root, `test/fixtures/cicd/recovery/${name}.json`));
const registry = loadConstraintRegistry();
const ids = ['main-green-gate', 'bisect-revert', 'keep-migrations', 'repair-ships-on-red',
  'repair-migrates-with-repair', 'backpressure-bound', 'fix-forward'].map(name => `recovery.${name}`);
function environment(enforcement = 'blocking', only?: string, active = registry) {
  const env = read(path.join(root, 'test/fixtures/cicd/valid/ci-environment.json'));
  env.spec.constraints = [{ profile: 'aiwg:cicd-complete/enterprise-cost', overrides:
    active.profiles.get('aiwg:cicd-complete/enterprise-cost').spec.constraints.map((entry: { id: string }) => ({
      id: entry.id, enforcement: entry.id.startsWith('recovery.') && (!only || only === entry.id) ? enforcement : 'off',
    })) }];
  return env;
}
function audit(pipeline = fixture('pipeline'), evidence = {
  shippedMigrations: [], proposedMigrations: [], runHistory: fixture('history'),
}) {
  return validateConstraints(pipeline, [environment()], registry, {
    phase: 'audit-time', validators: createRecoveryValidators(evidence),
  });
}
const job = (pipeline: any, id: string) => pipeline.spec.stages[0].jobs.find((candidate: any) => candidate.id === id);

describe('red-main constraint definitions and opt-in profile', () => {
  it('registers all seven definitions with strict params, rationale, trade-offs and explicit enforcement', () => {
    const profile = registry.profiles.get('aiwg:cicd-complete/enterprise-cost');
    const manifest = read(path.join(framework, 'manifest.json'));
    const entries = profile.spec.constraints.filter((entry: { id: string }) => entry.id.startsWith('recovery.'));
    expect(entries.map((entry: { id: string }) => entry.id)).toEqual(ids);
    for (const entry of entries) {
      expect(manifest.constraints).toContain(entry.id);
      expect(['advisory', 'blocking']).toContain(entry.enforcement);
      const definition = read(path.join(framework, `constraints/${entry.id}.json`));
      const validate = new Ajv({ strict: true }).compile(definition.spec.params);
      expect(validate(entry.params)).toBe(true);
      expect(validate({ ...entry.params, unknown: true })).toBe(false);
      expect(definition.spec.rationale.length).toBeGreaterThan(20);
      expect(definition.spec.tradeoff.length).toBeGreaterThan(20);
      expect(definition.spec.check.validator).toBe(entry.id);
    }
    expect(entries.find((entry: any) => entry.id === 'recovery.main-green-gate').params).toEqual({ fix_label: 'fixes-main' });
    expect(entries.find((entry: any) => entry.id === 'recovery.bisect-revert').params).toEqual({ max_in_flight: 1 });
  });

  it.each([
    ['main-green-gate', { fix_label: '' }], ['bisect-revert', { max_in_flight: 0 }],
    ['repair-ships-on-red', { repair_workers: [] }], ['backpressure-bound', { alert_threshold: 1 }],
  ])('rejects invalid %s overrides', (name, params) => {
    const env = environment();
    env.spec.constraints[0].overrides.find((entry: any) => entry.id === `recovery.${name}`).params = params;
    expect(() => resolveEnvironmentConstraints(env, registry)).toThrow(`recovery.${name}`);
  });

  it('preserves unprofiled inputs and validates a complete recovery design and offline audit', () => {
    const pipeline = fixture('pipeline');
    const before = JSON.stringify(pipeline);
    const env = environment();
    delete env.spec.constraints;
    expect(renderWithConstraints(pipeline, [env], registry, (doc: any) => JSON.stringify(doc))).toBe(before);
    expect(validateConstraints(pipeline, [environment()], registry).valid).toBe(true);
    expect(audit()).toEqual({ valid: true, diagnostics: [] });
    expect(JSON.stringify(pipeline)).toBe(before);
  });

  it('isolates recovery fixtures when another family populates enterprise-cost', () => {
    const active = loadConstraintRegistry({ extensionRoots: [path.join(root, 'test/fixtures/cicd/constraints/extension')] });
    const profile = active.profiles.get('aiwg:cicd-complete/enterprise-cost');
    profile.spec.constraints.push(active.profiles.get('example:fixture').spec.constraints[0]);
    const env = environment('blocking', undefined, active);
    expect(resolveEnvironmentConstraints(env, active).find((entry: any) => entry.id === 'example.required-input').enforcement).toBe('off');
    expect(validateConstraints(fixture('pipeline'), [env], active)).toEqual({ valid: true, diagnostics: [] });
  });
});

describe('ci-pipeline-audit recovery fixtures', () => {
  it.each([
    ['missing-main-green', 'recovery.main-green-gate', 'merge path'],
    ['missing-repair-migrator', 'recovery.repair-migrates-with-repair', 'bisect-deploy'],
  ])('detects %s with a located constraint diagnostic', (name, id, subject) => {
    const result = audit(fixture(name));
    expect(result.valid).toBe(false);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ id, message: expect.stringContaining(subject) }));
  });

  it('detects a revert deleting a shipped migration and accepts an additive forward migration', () => {
    const evidence = { ...fixture('migration-revert'), runHistory: fixture('history') };
    expect(audit(fixture('pipeline'), evidence).diagnostics).toContainEqual(expect.objectContaining({
      id: 'recovery.keep-migrations', subject: "migration 'migrations/001.sql'", message: expect.stringContaining('deletes'),
    }));
    evidence.proposedMigrations = [...evidence.shippedMigrations, { path: 'migrations/002.sql', digest: 'sha256:new' }];
    expect(audit(fixture('pipeline'), evidence).valid).toBe(true);
    evidence.proposedMigrations[0] = { ...evidence.shippedMigrations[0], digest: 'sha256:changed' };
    expect(audit(fixture('pipeline'), evidence).diagnostics[0].message).toContain('modifies');
  });

  it('reports missing audit evidence as unavailable rather than passing it', () => {
    const result = validateConstraints(fixture('pipeline'), [environment()], registry, { phase: 'audit-time' });
    expect(result.valid).toBe(false);
    expect(result.diagnostics.map((item: any) => item.id)).toEqual(['recovery.keep-migrations', 'recovery.backpressure-bound']);
    expect(result.diagnostics.every((item: any) => item.message.includes('unavailable'))).toBe(true);
  });

  it.each(['rerun_on_green', 'required_verdict', 'fail_on_red'])('requires main gate control %s', key => {
    const pipeline = fixture('pipeline');
    job(pipeline, 'main-green').inputs.recovery[key] = false;
    expect(audit(pipeline).valid).toBe(false);
  });

  it('applies fix-label and single-flight parameter overrides', () => {
    const pipeline = fixture('pipeline');
    const env = environment();
    env.spec.constraints[0].overrides.find((entry: any) => entry.id === ids[0]).params = { fix_label: 'repair-approved' };
    env.spec.constraints[0].overrides.find((entry: any) => entry.id === ids[1]).params = { max_in_flight: 2 };
    expect(validateConstraints(pipeline, [env], registry).diagnostics.map((item: any) => item.id)).toEqual(ids.slice(0, 2));
    job(pipeline, 'main-green').inputs.recovery.fix_label = 'repair-approved';
    job(pipeline, 'bisect-revert').inputs.recovery.max_in_flight = 2;
    expect(validateConstraints(pipeline, [env], registry).valid).toBe(true);
  });

  it.each(['freeze_batch', 'rerun_failures', 'bisect_frozen_range', 'propose_reverts', 'auto_merge_on_original_checks', 'original_checks'])
  ('requires bisect-revert control %s', key => {
    const pipeline = fixture('pipeline');
    delete job(pipeline, 'bisect-revert').inputs.recovery[key];
    expect(audit(pipeline).diagnostics.map((item: any) => item.id)).toContain('recovery.bisect-revert');
  });

  it.each(['wrong-worker', 'wrong-build', 'main-migrator', 'deploy-race', 'build-race', 'missing-tests'])
  ('detects unsafe repair binding: %s', scenario => {
    const pipeline = fixture('pipeline');
    const deploy = job(pipeline, 'bisect-deploy');
    const migration = job(pipeline, 'bisect-migrate');
    if (scenario === 'wrong-worker') migration.inputs.recovery.worker = 'main';
    if (scenario === 'wrong-build') migration.inputs.recovery.build_job = 'main-build';
    if (scenario === 'main-migrator') deploy.inputs.recovery.pre_deploy_migration = 'shipped-migrations';
    if (scenario === 'deploy-race') deploy.depends_on = ['bisect-build'];
    if (scenario === 'build-race') migration.depends_on = [];
    if (scenario === 'missing-tests') job(pipeline, 'bisect-build').depends_on = [];
    expect(audit(pipeline).valid).toBe(false);
  });

  it.each(['default_response', 'revert_when_cleaner', 'issue_when_not_immediate'])('requires fix-forward control %s', key => {
    const pipeline = fixture('pipeline');
    delete job(pipeline, 'fix-forward').inputs.recovery[key];
    expect(audit(pipeline).diagnostics.map((item: any) => item.id)).toContain('recovery.fix-forward');
  });

  it.each(['off', 'advisory', 'blocking'])('enforces %s through the existing provider projection guard', enforcement => {
    const project = vi.fn((pipeline: any) => pipeline.spec.stages[0].jobs);
    const warn = vi.fn();
    const pipeline = fixture('missing-repair-migrator');
    const env = environment(enforcement, 'recovery.repair-migrates-with-repair');
    if (enforcement === 'blocking') {
      expect(() => renderWithConstraints(pipeline, [env], registry, project, { warn })).toThrow('bisect-deploy');
      expect(project).not.toHaveBeenCalled();
    } else {
      expect(renderWithConstraints(pipeline, [env], registry, project, { warn })).toEqual(pipeline.spec.stages[0].jobs);
      expect(warn).toHaveBeenCalledTimes(enforcement === 'advisory' ? 1 : 0);
    }
  });
});

describe('ci-assess weekly recovery backpressure', () => {
  it('reports lambda, T, p, r with units and sample counts from normalized run history', () => {
    const result = assessRecoveryBackpressure(fixture('history'));
    expect(result.status).toBe('available');
    expect(result.inputs).toEqual({ lambda: 100 / 604800, T: 900, p: 0.02, r: 900 });
    expect(result.n).toBeCloseTo((100 / 604800 * 900) / (1 - 100 / 604800 * 0.02 * 900));
    expect(result.alert).toBe(false);
    expect(result.samples).toEqual({ merges: 100, qualifications: 2, culprits: 2 });
  });

  it.each([undefined, {}, { ...fixture('history'), window_seconds: 60 },
    { ...fixture('history'), recovery_seconds: [-1] }, { ...fixture('history'), merges: 1 }])
  ('marks absent or incomplete history unavailable: %j', history => {
    expect(assessRecoveryBackpressure(history)).toMatchObject({ status: 'unavailable',
      inputs: { lambda: null, T: null, p: null, r: null }, n: null, alert: null });
  });

  it('alerts strictly above the threshold and marks an unstable denominator saturated', () => {
    const history = { window_seconds: 604800, merges: 1, qualification_seconds: [600], recovery_seconds: [181440] };
    expect(assessRecoveryBackpressure(history).alert).toBe(false);
    history.recovery_seconds = [181441];
    expect(assessRecoveryBackpressure(history).alert).toBe(true);
    expect(audit(fixture('pipeline'), { shippedMigrations: [], proposedMigrations: [], runHistory: history }).valid).toBe(false);
    history.recovery_seconds = [604800];
    expect(assessRecoveryBackpressure(history)).toMatchObject({ status: 'saturated', n: null, alert: true });
  });

  it('keeps an observed zero-recovery week available', () => {
    expect(assessRecoveryBackpressure({ ...fixture('history'), recovery_seconds: [] })).toMatchObject({
      status: 'available', inputs: { p: 0, r: 0 }, load: 0, alert: false,
    });
  });
});
