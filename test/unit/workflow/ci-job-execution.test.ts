/** Offline v1 ordered workspace, matrix scope, environment binding and drift (#4474/4475/4480). */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { load } from 'js-yaml';
import { loadConstraintRegistry, validateConstraints, renderWithConstraints, runConstraintValidation } from '../../../agentic/code/frameworks/cicd-complete/validators/constraints.mjs';
import { matrixLegs, resolveJobExecution } from '../../../agentic/code/frameworks/cicd-complete/validators/job-execution.mjs';
import { buildOpsSchemaRegistry, validateOpsArtifact } from '../../../tools/validation/ops-template-conformance.mjs';

const root = path.resolve(__dirname, '../../..');
const directory = path.join(root, 'test/fixtures/cicd/job-execution');
const read = (file: string) => readFileSync(path.join(directory, file), 'utf8');
const json = (file: string) => JSON.parse(read(file));
const registry = loadConstraintRegistry();
function fixture(provider = 'gitea-actions') {
  return { pipeline: json('pipeline.json'), environments: json('environments.json'),
    bindings: json(`${provider}-bindings.json`), workflow: load(readFileSync(path.join(root,
      `test/fixtures/cicd/rendered/${provider}/ci-pipeline-ordered.yml`), 'utf8')) as any };
}
function audit(data: ReturnType<typeof fixture>) {
  return validateConstraints(data.pipeline, data.environments, registry,
    { executionBindings: data.bindings, workflows: [data.workflow] });
}

describe('ordered source job conformance', () => {
  it.each(['gitea-actions', 'github-actions'])('preserves all nine groups and every source step for %s', provider => {
    const data = fixture(provider);
    const source = json('source.json');
    const jobs = data.pipeline.spec.stages[0].jobs;
    expect(jobs.map((job: any) => job.id)).toEqual(Object.keys(source.jobs));
    expect(Object.keys(data.workflow.jobs)).toEqual(Object.keys(source.jobs));
    expect(jobs.flatMap((job: any) => job.steps)).toHaveLength(82);
    for (const job of jobs) {
      const original = source.jobs[job.id];
      expect(job.name).toBe(original.name);
      expect(job.env).toEqual(original.env);
      expect(job.steps.map((step: any) => step.name)).toEqual(original.steps.map((step: any) => step.name));
      expect(job.steps.map((step: any) => step.inputs.command)).toEqual(original.steps.map((step: any) => step.run));
      expect(job.steps.map((step: any) => step.env)).toEqual(original.steps.map((step: any) => step.env));
      expect(data.workflow.jobs[job.id].needs).toEqual(original.needs);
    }
    expect(audit(data)).toEqual({ valid: true, diagnostics: [] });
    const ops = buildOpsSchemaRegistry(root);
    expect(validateOpsArtifact(data.pipeline, { registry: ops }).diagnostics).toEqual([]);
    const receipt = resolveJobExecution(data.pipeline, data.environments, data.bindings);
    expect(receipt.filter((item: any) => item.labels.includes('aiwg-ci'))).toHaveLength(1);
    expect(receipt.filter((item: any) => item.labels.includes('ubuntu-latest'))).toHaveLength(8);
    expect(receipt.every((item: any) => item.liveRegistration === 'unverified')).toBe(true);
    expect(receipt.flatMap((item: any) => item.steps)).toHaveLength(82);
    expect(receipt.map((item: any) => item.legs.length)).toEqual([1, 4, 1, 3, 1, 1, 4, 1, 1]);
    expect(receipt.reduce((sum: number, item: any) => sum + item.legs.length, 0)).toBe(17);
    for (const id of ['test-shards', 'deployment', 'packaging']) {
      expect(data.workflow.jobs[id].strategy['fail-fast']).toBe(false);
      // Substitute only in the test oracle to prove all preserved references have a value.
      for (const leg of receipt.find((item: any) => item.job === id)!.legs) {
        const expanded = JSON.stringify(data.workflow.jobs[id]).replace(/\$\{\{ matrix\.(\w+) \}\}/g,
          (_: string, key: string) => String(leg[key]));
        expect(expanded).not.toContain('${{ matrix.');
      }
    }
  });

  it('consumes installed dependencies, built output and evidence in one local workspace', () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'ci-shared-workspace-'));
    try {
      // This fixture runs only safe local probes, never the frozen source pipeline.
      const data = fixture();
      data.pipeline.spec.stages[0].jobs = [{ id: 'workspace-proof', environment: { kind: 'CIEnvironment', name: 'aiwg-ci' }, steps: [
        { id: 'install', capability: 'ci-test', inputs: { suite: 'probe', workspace: '.', command: "require('fs').mkdirSync('node_modules'); require('fs').writeFileSync('node_modules/dependency','installed')" } },
        { id: 'build', capability: 'ci-test', inputs: { suite: 'probe', workspace: '.', command: "const fs=require('fs'); fs.mkdirSync('dist'); fs.writeFileSync('dist/cli',fs.readFileSync('node_modules/dependency')+' built')" } },
        { id: 'consume', capability: 'ci-test', inputs: { suite: 'probe', workspace: '.', command: "const fs=require('fs'); if(fs.readFileSync('dist/cli','utf8')!=='installed built')process.exit(1); fs.writeFileSync('evidence.json',JSON.stringify({consumed:true}))" } },
      ] }];
      expect(registry.validatePipeline(data.pipeline)).toBe(true);
      expect(resolveJobExecution(data.pipeline, data.environments, data.bindings)[0].workspace).toBe('shared-per-leg');
      for (const step of data.pipeline.spec.stages[0].jobs[0].steps) {
        const result = spawnSync(process.execPath, ['-e', step.inputs.command], { cwd: workspace, timeout: 5000, encoding: 'utf8' });
        expect(result.status, result.stderr).toBe(0);
      }
      expect(JSON.parse(readFileSync(path.join(workspace, 'evidence.json'), 'utf8'))).toEqual({ consumed: true });
      expect(existsSync(path.join(workspace, 'node_modules/dependency'))).toBe(true);
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });
});

describe('matrix semantics and additive schema', () => {
  it('merges include into original legs, appends incompatible rows and excludes combinations', () => {
    expect(matrixLegs({ matrix: { dimensions: { os: ['linux', 'mac'], version: [20, 24] },
      exclude: [{ os: 'mac', version: 20 }], include: [{ tool: 'node' }, { os: 'linux', tool: 'npm' }, { os: 'windows', version: 24, tool: 'node' }] } }))
      .toEqual([{ os: 'linux', version: 20, tool: 'npm' }, { os: 'linux', version: 24, tool: 'npm' },
        { os: 'mac', version: 24, tool: 'node' }, { os: 'windows', version: 24, tool: 'node' }]);
  });
  it.each([
    { dimensions: { shard: [] } }, { dimensions: { shard: [null] } },
    { dimensions: { shard: [1, 1] } }, { dimensions: { include: [1] } },
    { dimensions: { shard: [1] }, include: [{ shard: {} }] },
  ])('rejects malformed typed matrix %j', matrix => {
    const data = fixture(); data.pipeline.spec.stages[0].jobs[1].strategy.matrix = matrix;
    expect(registry.validatePipeline(data.pipeline)).toBe(false);
  });
  it.each(['if', 'timeout_minutes', 'concurrency'])('leaves step %s unsupported for later changes', key => {
    const data = fixture(); data.pipeline.spec.stages[0].jobs[0].steps[0][key] = 1;
    expect(registry.validatePipeline(data.pipeline)).toBe(false);
  });
  it('rejects both invocation forms, empty steps and neither form', () => {
    for (const edit of [(job: any) => { job.capability = 'ci-test'; }, (job: any) => { job.steps = []; },
      (job: any) => { delete job.steps; }]) {
      const data = fixture(); edit(data.pipeline.spec.stages[0].jobs[0]);
      expect(registry.validatePipeline(data.pipeline)).toBe(false);
    }
  });
  it.each(['${{ matrix.missing }}', '${{ matrix["shard"] }}', '${{ matrix.shard + 1 }}', '${{ matrix.shard'])('rejects invalid reference %s before projection', expression => {
    const data = fixture(); data.pipeline.spec.stages[0].jobs[1].name = expression;
    const project = vi.fn();
    expect(() => renderWithConstraints(data.pipeline, data.environments, registry, project, { executionBindings: data.bindings })).toThrow('matrix');
    expect(project).not.toHaveBeenCalled();
  });
  it('rejects matrix use outside its job, static controls and absent include keys', () => {
    for (const edit of [(p: any) => { p.metadata.name = '${{ matrix.shard }}'; },
      (p: any) => { p.spec.stages[0].jobs[0].name = '${{ matrix.shard }}'; },
      (p: any) => { p.spec.stages[0].jobs[1].environment.name = '${{ matrix.shard }}'; },
      (p: any) => { const j = p.spec.stages[0].jobs[1]; j.strategy.matrix.include = [{ shard: 5 }]; j.strategy.matrix.include[0].extra = true; j.name = '${{ matrix.extra }}'; }]) {
      const data = fixture(); edit(data.pipeline);
      expect(() => audit(data)).toThrow();
    }
  });
  it('requires static matrix definitions and static invocation identifiers', () => {
    for (const edit of [(job: any) => { job.strategy.matrix.dimensions.shard = ['${{ github.ref }}']; },
      (job: any) => { job.steps[0].capability = '${{ github.job }}'; }]) {
      const data = fixture(); edit(data.pipeline.spec.stages[0].jobs[1]);
      expect(() => audit(data)).toThrow('dynamic value scope');
    }
  });
  it('bounds expansion and rejects empty expansions or invalid exclusions', () => {
    for (const matrix of [{ dimensions: { n: Array.from({ length: 257 }, (_, i) => i) } },
      { dimensions: { n: [1] }, exclude: [{ n: 1 }] }, { dimensions: { n: [1] }, exclude: [{ missing: true }] }]) {
      expect(() => matrixLegs({ matrix })).toThrow();
    }
  });
});

describe('environment and drift preflight', () => {
  it.each(['missing', 'unbound', 'ambiguous', 'unlisted', 'registration', 'trust', 'runtime', 'digest'])('fails closed on %s selection/evidence', mode => {
    const data = fixture(); const job = data.pipeline.spec.stages[0].jobs[0];
    if (mode === 'missing') data.environments.shift();
    if (mode === 'unbound') delete job.environment;
    if (mode === 'ambiguous') data.environments.push(data.environments[0]);
    if (mode === 'unlisted') job.environment.name = 'elsewhere';
    if (mode === 'registration') data.bindings.registrations = [];
    if (mode === 'trust') delete data.bindings.registrations[0].trust;
    if (mode === 'runtime') delete data.bindings.registrations[0].execution.runtime;
    if (mode === 'digest') data.bindings.registrations[0].execution.image = 'node:latest';
    expect(() => audit(data)).toThrow();
  });
  it('rejects ambiguous inventory and reserved adapter variables', () => {
    const data = fixture(); data.bindings.registrations.push(data.bindings.registrations[0]);
    expect(() => audit(data)).toThrow('ambiguous runner');
    const other = fixture(); other.pipeline.spec.stages[0].jobs[0].env = { CI_INPUTS: 'injected' };
    expect(() => audit(other)).toThrow('reserved');
  });
  it.each(['order', 'missing', 'extra', 'command', 'inputs', 'labels', 'matrix', 'name', 'env', 'environment', 'dependency', 'runtime', 'extra-env', 'retry'])('detects %s drift', mode => {
    const data = fixture(); const job = data.workflow.jobs['test-shards'];
    if (mode === 'order') job.steps.reverse();
    if (mode === 'missing') job.steps.pop();
    if (mode === 'extra') job.steps.push({ id: 'unmapped', run: 'true' });
    if (mode === 'command') job.steps[1].run = 'echo bypass';
    if (mode === 'inputs') job.steps[1].env.CI_INPUTS = '{}';
    if (mode === 'labels') job['runs-on'] = ['aiwg-ci'];
    if (mode === 'matrix') job.strategy['fail-fast'] = true;
    if (mode === 'name') job.name = 'changed';
    if (mode === 'env') data.workflow.jobs.deployment.env.AIWG_DEPLOYMENT_SHARD = '1';
    if (mode === 'environment') job.steps[0].env.CI_ENVIRONMENT = 'aiwg-ci';
    if (mode === 'runtime') job.container = 'node:latest';
    if (mode === 'extra-env') job.steps[0].env.EXTRA = 'injected';
    if (mode === 'retry') job.steps[0].env.CI_RETRY = '{"max_attempts":9}';
    if (mode === 'dependency') data.workflow.jobs.build.needs = [];
    expect(() => audit(data)).toThrow();
  });
  it('checks the actual projection result and never returns an unchecked preview', () => {
    const data = fixture();
    const options = { executionBindings: data.bindings };
    expect(renderWithConstraints(data.pipeline, data.environments, registry,
      () => JSON.stringify(data.workflow), options)).toBe(JSON.stringify(data.workflow));
    expect(() => renderWithConstraints(data.pipeline, data.environments, registry, () => [], options)).toThrow('workflow preview');
    const changed = structuredClone(data.workflow);
    changed.jobs.test.steps[0].run = 'echo bypass';
    expect(() => renderWithConstraints(data.pipeline, data.environments, registry,
      () => changed, options)).toThrow('adapter');
    expect(() => validateConstraints(data.pipeline, data.environments, registry,
      { ...options, phase: 'audit-time' })).toThrow('workflow preview');
  });
  it('supports native matrices and explicit environments on the legacy capability form', () => {
    const data = fixture();
    const job = data.pipeline.spec.stages[0].jobs[1];
    const step = job.steps.at(-1);
    Object.assign(job, { capability: step.capability, inputs: step.inputs, env: step.env });
    delete job.steps;
    data.pipeline.spec.stages[0].jobs = [job];
    data.workflow.jobs = { [job.id]: { ...data.workflow.jobs[job.id], env: step.env, steps: [data.workflow.jobs[job.id].steps.at(-1)] } };
    expect(audit(data).valid).toBe(true);
  });
  it('accepts a sole legacy environment but rejects malformed typed references', () => {
    const data = fixture();
    const job = data.pipeline.spec.stages[0].jobs[0];
    data.pipeline.spec.stages[0].jobs = [job];
    data.pipeline.spec.environments = ['aiwg-ci'];
    delete job.environment;
    expect(resolveJobExecution(data.pipeline, data.environments, data.bindings)[0].environment).toBe('aiwg-ci');
    for (const reference of ['aiwg-ci', { name: 'aiwg-ci' }, { kind: 'Other', name: 'aiwg-ci' },
      { kind: 'CIEnvironment', name: 'aiwg-ci', apiVersion: 'cicd.aiwg.io/v2' }]) {
      job.environment = reference;
      expect(registry.validatePipeline(data.pipeline)).toBe(false);
    }
  });
  it('uses the existing offline CLI for preflight and audit with explicit bindings', () => {
    const temp = mkdtempSync(path.join(tmpdir(), 'ci-execution-'));
    try {
      const data = fixture();
      // CLI consumes one environment document per file.
      const files = data.environments.map((environment: any, i: number) => {
        const file = path.join(temp, `${i}.json`);
        writeFileSync(file, JSON.stringify(environment)); return file;
      });
      const stdout = vi.fn(); const stderr = vi.fn();
      expect(runConstraintValidation([path.join(directory, 'pipeline.json'), ...files,
        '--execution-bindings', path.join(directory, 'gitea-actions-bindings.json'), '--workflow',
        path.join(root, 'test/fixtures/cicd/rendered/gitea-actions/ci-pipeline-ordered.yml'), '--phase', 'audit-time'], { stdout, stderr })).toBe(0);
      expect(stderr).not.toHaveBeenCalled();
    } finally { rmSync(temp, { recursive: true, force: true }); }
  });
});
