/** Enterprise capacity policies through the shared CI render/audit contract (#4526). */
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { load } from 'js-yaml';
import {
  loadConstraintRegistry, resolveEnvironmentConstraints, validateConstraints, renderWithConstraints, runConstraintValidation,
} from '../../../agentic/code/frameworks/cicd-complete/validators/constraints.mjs';

const root = path.resolve(__dirname, '../../..');
const framework = path.join(root, 'agentic/code/frameworks/cicd-complete');
const fixture = (file: string) => path.join(root, 'test/fixtures/cicd/constraints/capacity', file);
const read = (file: string) => readFileSync(file, 'utf8');
const json = (file: string) => JSON.parse(read(file));
const input = () => json(fixture('pipeline.json'));
const registry = loadConstraintRegistry();
const ids = ['spot-first', 'scale-to-zero', 'pool-caps', 'pack-for-consolidation',
  'main-pool', 'self-hosted-only', 'job-timeouts-are-ceilings'].map(name => `capacity.${name}`);
function environment(file = 'environment.json') {
  const env = json(fixture(file));
  // Exercise capacity independently; ci-constraints tests the full combined profile.
  env.spec.constraints[0].overrides.push(...registry.profiles.get('aiwg:cicd-complete/enterprise-cost').spec.constraints
    .filter(entry => !ids.includes(entry.id)).map(entry => ({ id: entry.id, enforcement: 'off' })));
  return env;
}
const run = (pipeline = input(), env = environment(), phase = 'render-time') =>
  validateConstraints(pipeline, [env], registry, { phase });

describe('capacity definitions and opt-in enterprise profile', () => {
  it('strictly loads seven parameterized definitions with rationale and trade-offs', () => {
    const env = environment();
    delete env.spec.constraints[0].overrides;
    const entries = resolveEnvironmentConstraints(env, registry).filter(entry => entry.id.startsWith('capacity.'));
    expect(entries.map(entry => entry.id).sort()).toEqual([...ids].sort());
    for (const entry of entries) {
      expect(entry.enforcement).toBe('advisory');
      const definition = registry.definitions.get(entry.id);
      expect(definition.params(entry.params)).toBe(true);
      expect(definition.params({})).toBe(false);
      expect(definition.params({ ...entry.params, unknown: true })).toBe(false);
      expect(definition.rationale.length).toBeGreaterThan(20);
      expect(definition.tradeoff.length).toBeGreaterThan(20);
    }
  });

  it('accepts measured, capped, spot main capacity in both render and audit', () => {
    expect(run()).toEqual({ valid: true, diagnostics: [] });
    expect(run(input(), environment(), 'audit-time')).toEqual({ valid: true, diagnostics: [] });
  });

  it.each([
    ['idle runners', 'scale-to-zero', (p: any, e: any) => { e.spec.runner.pools[0].minRunners = 1; }],
    ['uncapped pool', 'pool-caps', (p: any, e: any) => { delete e.spec.runner.pools[0].maxRunners; }],
    ['unapproved on-demand', 'spot-first', (p: any, e: any) => { e.spec.runner.pools[0].capacity_type = 'on-demand'; }],
    ['zone beats spot', 'spot-first', (p: any, e: any) => { e.spec.runner.pools[0].zone_weight = 100; }],
    ['spreading beats packing', 'pack-for-consolidation', (p: any, e: any) => { e.spec.runner.pools[0].resource_weight = 90; }],
    ['main on PR pool', 'main-pool', (p: any) => { p.spec.stages[0].jobs[0].runner_pool = 'pull-requests'; }],
    ['hosted labels', 'self-hosted-only', (p: any) => { p.spec.stages[0].jobs[0].runner_labels = ['ubuntu-latest']; }],
    ['absent timeout', 'job-timeouts-are-ceilings', (p: any) => { delete p.spec.stages[0].jobs[0].timeout_minutes; }],
    ['absent median', 'job-timeouts-are-ceilings', (p: any) => { delete p.spec.stages[0].jobs[0].median_minutes; }],
    ['raised ceiling', 'job-timeouts-are-ceilings', (p: any) => { p.spec.stages[0].jobs[0].timeout_minutes = 6; }],
    ['unmeasured cap', 'pool-caps', (p: any, e: any) => { delete e.spec.runner.pools[0].peak_runners; }],
    ['cap exceeds reviewed limit', 'pool-caps', (p: any, e: any) => { e.spec.runner.pools[0].maxRunners = e.spec.runner.pools[0].peak_runners = 5; }],
  ])('detects %s through the same render and audit hook', (_name, id, mutate) => {
    const p = input(); const e = environment(); mutate(p, e);
    for (const phase of ['render-time', 'audit-time']) {
      const result = run(p, e, phase);
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(expect.objectContaining({ id: `capacity.${id}`, enforcement: 'blocking' }));
      expect(result.diagnostics.find(item => item.id === `capacity.${id}`).subject).toMatch(/^(pool|job) '/);
    }
  });

  it('retains built-in capacity hooks when a host supplies unrelated extension hooks', () => {
    expect(validateConstraints(input(), [environment()], registry, {
      validators: { 'example.custom': () => [] },
    })).toEqual({ valid: true, diagnostics: [] });
  });

  it('detects all six acceptance violations through the offline preflight CLI', () => {
    const stdout = vi.fn(); const stderr = vi.fn();
    const directory = mkdtempSync(path.join(tmpdir(), 'ci-capacity-'));
    try {
      const envFile = path.join(directory, 'environment.json');
      writeFileSync(envFile, JSON.stringify(environment('violating-environment.json')));
      expect(runConstraintValidation([fixture('violating-pipeline.json'), envFile,
        '--phase', 'audit-time'], { stdout, stderr })).toBe(1);
      const result = JSON.parse(stdout.mock.calls[0][0]);
      expect(new Set(result.diagnostics.map((item: any) => item.id))).toEqual(new Set(ids.filter(id => !id.endsWith('pack-for-consolidation'))));
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("capacity.main-pool: job 'test'"));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('warns in advisory mode, blocks projection in blocking mode, and skips off policies', () => {
    const p = json(fixture('violating-pipeline.json')); const e = environment();
    const project = vi.fn(() => 'preview'); const warn = vi.fn();
    expect(() => renderWithConstraints(p, [e], registry, project, { warn })).toThrow('capacity.main-pool');
    expect(project).not.toHaveBeenCalled();
    for (const override of e.spec.constraints[0].overrides.filter((entry: any) => ids.includes(entry.id))) override.enforcement = 'advisory';
    expect(renderWithConstraints(p, [e], registry, project, { warn })).toBe('preview');
    expect(warn).toHaveBeenCalled();
    for (const override of e.spec.constraints[0].overrides) override.enforcement = 'off';
    expect(run(p, e).diagnostics).toEqual([]);
    delete e.spec.constraints;
    expect(run(p, e).diagnostics).toEqual([]);
  });

  it('supports named critical exceptions and parameter overrides without permitting arbitrary labels', () => {
    const e = environment(); const pool = e.spec.runner.pools[0];
    pool.name = 'ops-critical'; pool.capacity_type = 'on-demand';
    e.spec.constraints[0].overrides.find((x: any) => x.id === 'capacity.pool-caps').params = {
      pool_caps: { 'ops-critical': 4, merge: 7, bisect: 7, main: 18 },
    };
    expect(run(input(), e).valid).toBe(true);
    e.spec.constraints[0].overrides.find((x: any) => x.id === 'capacity.spot-first').params = { on_demand_pools: [] };
    expect(run(input(), e).diagnostics.some(x => x.id === 'capacity.spot-first')).toBe(true);
    e.spec.constraints[0].overrides[0].params = { on_demand_pools: 1 };
    expect(() => run(input(), e)).toThrow('capacity.spot-first');
  });

  it('fails closed on absent inventories, unknown pools, duplicate names and ambiguous main labels', () => {
    const e = environment(); const p = input();
    p.spec.stages[0].jobs[0].runner_pool = 'unknown';
    expect(run(p, e).valid).toBe(false);
    e.spec.runner.pools[0].labels = [...e.spec.runner.pools[3].labels];
    expect(run(input(), e).diagnostics.some(x => x.id === 'capacity.main-pool')).toBe(true);
    e.spec.runner.pools.push(e.spec.runner.pools[0]);
    expect(run(input(), e).diagnostics.some(x => x.message.includes('duplicate'))).toBe(true);
    delete e.spec.runner.pools;
    expect(run(input(), e).diagnostics.some(x => x.message.includes('inventory'))).toBe(true);
  });

  it('reserves main for main pipelines and resolves default pool and label bindings', () => {
    const p = input(); const e = environment();
    delete p.spec.stages[0].jobs[0].runner_pool;
    expect(run(p, e).valid).toBe(true);
    p.spec.triggers = [{ type: 'pull_request', branches: ['main'] }];
    expect(run(p, e).diagnostics.some(x => x.id === 'capacity.main-pool')).toBe(true);
    e.spec.runner.default_pool = 'pull-requests';
    expect(run(p, e).valid).toBe(true);
    p.spec.triggers.push({ type: 'push', branches: ['main'] });
    expect(run(p, e).valid).toBe(false);
  });
});

for (const provider of ['github', 'gitea']) {
  describe(`${provider} capacity renderer recipe`, () => {
    it('preserves placement, timeout and capability invocation in an inert output preview', () => {
      const e = environment(); const p = input();
      const workflow: any = load(read(fixture(`${provider}-workflow.yml`)));
      expect(run(p, e).valid).toBe(true);
      const job = workflow.jobs.test;
      expect(job['runs-on']).toEqual(e.spec.runner.pools[3].labels);
      expect(job['timeout-minutes']).toBe(p.spec.stages[0].jobs[0].timeout_minutes);
      expect(job.steps[0].env.CI_CAPABILITY).toBe(p.spec.stages[0].jobs[0].capability);
      expect(JSON.parse(job.steps[0].env.CI_INPUTS)).toEqual(p.spec.stages[0].jobs[0].inputs);
      const recipe = read(path.join(root, `agentic/code/extensions/cicd-${provider}-actions/templates/cicd-${provider}-actions-workflow.md`));
      for (const field of ['runner_pool', 'runner_labels', 'timeout-minutes', 'not expressible', 'NodePool', 'build-time-budget']) {
        expect(recipe).toContain(field);
      }
    });
  });
}

it('renders ARC min/max values only for its supported adapter and records other gaps', () => {
  const values: any = load(read(fixture('github-main-values.yml')));
  const pool = environment().spec.runner.pools[3];
  expect(values).toEqual({ runnerScaleSetName: pool.name, minRunners: pool.minRunners, maxRunners: pool.maxRunners });
  const report = json(fixture('render-limitations.json'));
  expect(report['gitea-actions'].scaling).toBe('not expressible');
  expect(report['gitlab-ci'].workflow).toBe('not expressible');
  expect(report['github-actions'].scheduler).toBe('not expressible');
});
