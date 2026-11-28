/** Pipeline-shape opt-in policy, negative audit fixtures and inert provider render (#4527). */
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { load } from 'js-yaml';
import {
  loadConstraintRegistry, resolveEnvironmentConstraints, validateConstraints, renderWithConstraints, runConstraintValidation,
} from '../../../agentic/code/frameworks/cicd-complete/validators/constraints.mjs';
import { buildOpsSchemaRegistry, validateOpsArtifact } from '../../../tools/validation/ops-template-conformance.mjs';

const root = path.resolve(__dirname, '../../..');
const fixtures = path.join(root, 'test/fixtures/cicd/pipeline-shape');
const read = (file: string) => readFileSync(path.join(fixtures, file), 'utf8');
const json = (file: string) => JSON.parse(read(file));
const family = [
  'pr.verdict-budget', 'pr.oversize-moves-to-main', 'pr.cancel-superseded',
  'main.single-flight-batches', 'main.publish-qualified-tree', 'build.registry-is-cache',
  'merge.label-gated', 'gates.laptop-reproducible',
];
const registry = loadConstraintRegistry();
function inputs() {
  const environment = json('environment.json');
  // Keep this family's tests isolated as sibling enterprise-cost entries land.
  environment.spec.constraints[0].overrides = registry.profiles.get('aiwg:cicd-complete/enterprise-cost').spec.constraints
    .filter(entry => !family.includes(entry.id)).map(entry => ({ id: entry.id, enforcement: 'off' }));
  return { pipeline: json('pipeline.json'), environment,
    workflows: [load(read('github-actions.yml')) as any], shapeBindings: json('bindings.json') };
}
function audit(data = inputs(), phase = 'audit-time') {
  return validateConstraints(data.pipeline, [data.environment], registry,
    { workflows: data.workflows, shapeBindings: data.shapeBindings, phase });
}
function mutate(data: any, fixture: any) {
  const target = fixture.binding ? data.shapeBindings : data.workflows[0];
  const parent = fixture.path.slice(0, -1).reduce((object: any, key: string) => object[key], target);
  parent[fixture.path.at(-1)] = fixture.value;
}

describe('pipeline-shape definitions and adoption', () => {
  it('registers all eight strict definitions with explicit defaults, rationale and trade-offs', () => {
    const manifest = JSON.parse(readFileSync(path.join(root, 'agentic/code/frameworks/cicd-complete/manifest.json'), 'utf8'));
    expect(manifest.constraints).toEqual(expect.arrayContaining(family));
    const resolved = resolveEnvironmentConstraints(inputs().environment, registry);
    for (const id of family) {
      const entry = resolved.find(item => item.id === id);
      const definition = registry.definitions.get(id);
      expect(entry.enforcement).toBe('blocking');
      expect(definition.params(entry.params)).toBe(true);
      expect(definition.params({ ...entry.params, unknown: true })).toBe(false);
      expect(definition.rationale.length).toBeGreaterThan(20);
      expect(definition.tradeoff.length).toBeGreaterThan(20);
    }
    expect(resolved.find(item => item.id === 'pr.verdict-budget').params).toEqual({allowed_jobs:['static','contracts'],max_job_seconds:60});
  });

  it('validates all source capabilities and gates through the existing library', () => {
    const data = inputs();
    const ops = buildOpsSchemaRegistry(root);
    expect(validateOpsArtifact(data.pipeline, { registry: ops }).diagnostics).toEqual([]);
    expect(registry.validatePipeline(data.pipeline)).toBe(true);
    expect(registry.validateEnvironment(data.environment)).toBe(true);
    for (const stage of data.pipeline.spec.stages) for (const source of stage.jobs) {
      const step = data.workflows[0].jobs[source.id].steps.find((item: any) => item.env?.CI_CAPABILITY === source.capability);
      expect(JSON.parse(step.env.CI_RETRY)).toEqual(source.retry ?? { max_attempts: 1 });
    }
  });

  it.each(['schema', 'render-time', 'audit-time'])('accepts the complete reviewed GitHub preview in %s', phase => {
    expect(audit(inputs(), phase)).toEqual({ valid: true, diagnostics: [] });
  });

  it('requires preview evidence only when the profile is selected', () => {
    const data = inputs();
    expect(validateConstraints(data.pipeline, [data.environment], registry).valid).toBe(false);
    delete data.environment.spec.constraints;
    const project = vi.fn(() => 'unchanged');
    expect(renderWithConstraints(data.pipeline, [data.environment], registry, project)).toBe('unchanged');
    expect(project).toHaveBeenCalledOnce();
  });

  it('validates parameter overrides even for disabled entries', () => {
    const data = inputs();
    data.environment.spec.constraints[0].overrides.push({id:'pr.verdict-budget',enforcement:'off',params:{max_job_seconds:0}});
    expect(() => audit(data)).toThrow('pr.verdict-budget');
  });
});

describe('ci-pipeline-audit pipeline-shape regressions', () => {
  it.each(json('violations.json'))('flags $id at $path', fixture => {
    const data = inputs();
    mutate(data, fixture);
    const result = audit(data);
    expect(result.valid).toBe(false);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: fixture.id, enforcement: 'blocking', subject: expect.any(String) }),
    ]));
  });

  it.each(['off', 'advisory', 'blocking'])('honors %s enforcement without mutating previews', enforcement => {
    const data = inputs();
    data.workflows[0].jobs.static['timeout-minutes'] = 2;
    data.environment.spec.constraints[0].overrides.push({id:'pr.verdict-budget',enforcement});
    const before = JSON.stringify(data);
    const result = audit(data);
    expect(result.valid).toBe(enforcement !== 'blocking');
    expect(result.diagnostics.filter(item => item.id === 'pr.verdict-budget')).toHaveLength(enforcement === 'off' ? 0 : 1);
    expect(JSON.stringify(data)).toBe(before);
  });

  it('catches image work placed on PRs and extra unbounded shell tests', () => {
    const data = inputs();
    data.workflows[0].jobs.image.if = "${{ github.event_name == 'pull_request' }}";
    expect(audit(data).diagnostics.some(item => item.id === 'build.registry-is-cache')).toBe(true);
    const other = inputs();
    other.workflows[0].jobs.static.steps.push({run:'npm test'});
    expect(audit(other).diagnostics.some(item => item.id === 'pr.verdict-budget')).toBe(true);
  });

  it('does not confuse runner wait with the running job budget', () => {
    const data = inputs();
    // A queued-time observation cannot relax or consume the provider execution timeout.
    data.shapeBindings.runner_wait_seconds = 900;
    expect(audit(data).valid).toBe(true);
    data.workflows[0].jobs.static['timeout-minutes'] = 1.1;
    expect(audit(data).valid).toBe(false);
  });

  it('bounds PR helpers and refuses hidden image publication or discarded dependencies', () => {
    const helpers = inputs();
    helpers.workflows[0].jobs.merge.steps.push({run:'npm test'});
    expect(audit(helpers).diagnostics.some(item => item.id === 'pr.verdict-budget')).toBe(true);
    const publish = inputs();
    publish.workflows[0].jobs.qualification.steps.push({env:{CI_CAPABILITY:'docker-push',CI_INPUTS:'{}'},run:publish.shapeBindings.capability_command});
    expect(audit(publish).diagnostics.some(item => item.id === 'build.registry-is-cache')).toBe(true);
    const dependencies = inputs();
    dependencies.workflows[0].jobs.image.needs = [];
    expect(audit(dependencies).valid).toBe(false);
  });

  it('checks reviewed trigger placement and unsupported provider projections', () => {
    const data = inputs();
    data.pipeline.spec.triggers = [{type:'manual'}];
    expect(audit(data).valid).toBe(false);
    const unsupported = inputs();
    unsupported.shapeBindings.provider = 'gitea-actions';
    expect(audit(unsupported).valid).toBe(false);
  });

  it('honors a changed label and budget only when the rendered contract also matches', () => {
    const data = inputs();
    data.environment.spec.constraints[0].overrides.push({id:'merge.label-gated',params:{label:'ship'}});
    expect(audit(data).valid).toBe(false);
    data.workflows[0].jobs.merge.steps[1].env.CI_MERGE = JSON.stringify({label:'ship',head:'${{ github.event.pull_request.head.sha }}',recheck_head_and_verdicts:true});
    expect(audit(data).valid).toBe(true);
    data.environment.spec.constraints[0].overrides.push({id:'pr.verdict-budget',params:{max_job_seconds:120}});
    expect(audit(data).valid).toBe(false);
    const gate = data.workflows[0].jobs['verdict-budget'].steps[1];
    const definition = JSON.parse(gate.env.CI_GATE);
    definition.parameters.maxBuildSeconds = 120;
    gate.env.CI_GATE = JSON.stringify(definition);
    data.pipeline.spec.gates[0] = definition;
    expect(audit(data).valid).toBe(true);
  });

  it('rejects missing checks, missing slow-check issues and alternate publication trees', () => {
    const data = inputs();
    delete data.workflows[0].jobs.contracts;
    expect(audit(data).valid).toBe(false);
    const slow = inputs();
    slow.shapeBindings.slow_checks[0].command = 'echo silently dropped';
    expect(audit(slow).diagnostics.some(item => item.id === 'pr.oversize-moves-to-main')).toBe(true);
    const publish = inputs();
    publish.workflows[0].jobs.publish.needs = ['image'];
    expect(audit(publish).diagnostics.some(item => item.id === 'main.publish-qualified-tree')).toBe(true);
  });
});

describe('ci-render and offline CLI integration', () => {
  it('returns the checked preview and blocks an unqualified release before projection', () => {
    const data = inputs();
    const project = vi.fn(() => read('github-actions.yml'));
    const options = {workflows:data.workflows,shapeBindings:data.shapeBindings};
    expect(renderWithConstraints(data.pipeline,[data.environment],registry,project,options)).toBe(read('github-actions.yml'));
    data.workflows[0].jobs.publish.if = '${{ always() }}';
    project.mockClear();
    expect(() => renderWithConstraints(data.pipeline,[data.environment],registry,project,options)).toThrow('main.publish-qualified-tree');
    expect(project).not.toHaveBeenCalled();
  });

  it('uses the existing validator command for audit and render with no provider calls', () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const directory = mkdtempSync(path.join(tmpdir(),'ci-shape-'));
    try {
      const env = path.join(directory,'environment.json');
      writeFileSync(env,JSON.stringify(inputs().environment));
      const argv = [path.join(fixtures,'pipeline.json'),env];
      expect(runConstraintValidation([...argv,'--workflow',path.join(fixtures,'github-actions.yml'),
        '--shape-bindings',path.join(fixtures,'bindings.json'),'--phase','audit-time'],{stdout,stderr})).toBe(0);
      expect(JSON.parse(stdout.mock.calls[0][0])).toEqual({valid:true,diagnostics:[]});
      expect(stderr).not.toHaveBeenCalled();
      expect(runConstraintValidation(argv,{stdout,stderr})).toBe(1);
    } finally { rmSync(directory,{recursive:true,force:true}); }
  });
});
