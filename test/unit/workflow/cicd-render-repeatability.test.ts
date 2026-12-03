/** Independent fresh-process renders plus source-to-preview semantic checks (#4482). */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { load } from 'js-yaml';
import { loadConstraintRegistry, renderRepeatably, renderWithConstraints } from '../../../agentic/code/frameworks/cicd-complete/validators/constraints.mjs';
import { lowerJobExecution } from '../../../agentic/code/frameworks/cicd-complete/validators/job-execution.mjs';

const root = process.cwd(); const registry = loadConstraintRegistry();
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const json = (file: string) => JSON.parse(read(file));
function fixture(provider: string, family = 'governed-controls') {
  const base = `test/fixtures/cicd/${family}`;
  const extension = `agentic/code/extensions/cicd-${provider}`;
  const pipeline = json(`${base}/${family === 'job-execution' ? 'pipeline' : `${provider}-pipeline`}.json`);
  const environments = json(`${base}/environments.json`);
  const bindings = json(`${base}/${provider}-bindings.json`);
  const options = { executionBindings: bindings, template: read(`${extension}/templates/cicd-${provider}-workflow.md`),
    pins: read(`${extension}/templates/ci-action-pins.txt`) };
  return { pipeline, environments, bindings, options };
}
function independent(pipeline: any, environments: any, bindings: any) {
  const child = spawnSync(process.execPath, ['test/fixtures/cicd/runtime-adapters/render.mjs'], { cwd: root,
    input: JSON.stringify({ pipeline, environments, bindings }), encoding: 'utf8', timeout: 10000, maxBuffer: 2 * 1024 * 1024 });
  if (child.status !== 0) throw new Error(child.stderr);
  return child.stdout;
}
function render(data: ReturnType<typeof fixture>, project = independent) {
  return renderRepeatably(data.pipeline, data.environments, registry, project, data.options);
}

describe.each(['gitea-actions', 'github-actions'])('%s repeated lowering', provider => {
  it.each(['job-execution', 'governed-controls'])('matches the reviewed %s golden in two independent processes and semantic audits', family => {
    const data = fixture(provider, family);
    const result = render(data);
    const golden = read(`test/fixtures/cicd/rendered/${provider}/ci-pipeline-${family === 'job-execution' ? 'ordered' : 'controls'}.yml`);
    expect(result.output).toBe(golden);
    expect(load(result.output)).toEqual(load(golden));
    expect((load(result.output) as any).permissions).toEqual(provider === 'github-actions' ? { contents: 'read' } : undefined);
    expect(result.receipt).toMatchObject({ renders: 2, semantic_audit: 'PASS', provider_acceptance: 'unverified' });
    for (const field of ['input_digest', 'binding_plan_digest', 'template_digest', 'pin_digest', 'output_digest', 'semantic_digest']) {
      expect(result.receipt[field]).toMatch(/^sha256:[a-f0-9]{64}$/);
    }
    expect(result.receipt.execution.reduce((count: number, job: any) => count + job.legs.length, 0)).toBe(17);
  });
  it('detects a renderer that changes bytes while preserving semantics', () => {
    const data = fixture(provider); let count = 0;
    expect(() => render(data, (p, e, b) => independent(p, e, b) + `# render ${count++}\n`)).toThrow('output bytes differ');
  });
  it.each(['trigger', 'matrix', 'command', 'binding-selector', 'group', 'extra-job', 'extra-permission', 'extra-step-control', 'extra-gate-control', 'dependency'])('detects repeatable but wrong %s rendering independently of serializer equality', mutation => {
    const data = fixture(provider);
    const project = (p: any, e: any, b: any) => {
      const workflow: any = load(independent(p, e, b)); const job = workflow.jobs.test;
      if (mutation === 'trigger') workflow.on.push.branches = ['wrong'];
      if (mutation === 'matrix') workflow.jobs['test-shards'].strategy.matrix.shard = [99];
      if (mutation === 'binding-selector') job.steps[0].env.CI_BINDING = 'wrong/step';
      if (mutation === 'command') job.steps[0].run = 'true';
      if (mutation === 'group') delete workflow.concurrency;
      if (mutation === 'extra-job') workflow.jobs.injected = job;
      if (mutation === 'extra-permission') workflow.permissions = { contents: 'write' };
      if (mutation === 'extra-step-control') job.steps[0].shell = 'unsafe';
      if (mutation === 'extra-gate-control') workflow.jobs['verify-gate-1'].concurrency = { group: 'wrong', 'cancel-in-progress': true };
      if (mutation === 'dependency') job.needs = ['build'];
      return JSON.stringify(workflow) + '\n';
    };
    expect(project(data.pipeline, data.environments, data.bindings)).toBe(project(data.pipeline, data.environments, data.bindings));
    expect(() => render(data, project)).toThrow(/drift|extra|unsupported|adapter/);
  });
  it.each(['filtered-manual', 'filtered-schedule', 'unexpected-cron', 'missing-version', 'missing-gates', 'invalid-job-id', 'rollout', 'protected', 'cycle', 'unknown-stage', 'helper-collision'])('blocks unsupported %s before invoking the renderer', kind => {
    const data = fixture(provider);
    if (kind === 'unexpected-cron') data.pipeline.spec.triggers = [{ type: 'push', cron: '0 1 * * *' }];
    if (kind === 'invalid-job-id') { data.bindings.gates['bad:id'] = data.bindings.gates['verify-gate-1']; delete data.bindings.gates['verify-gate-1']; }
    if (kind === 'missing-gates') delete data.bindings.gates;
    if (kind === 'missing-version') delete data.bindings.apiVersion;
    if (kind === 'filtered-manual') data.pipeline.spec.triggers = [{ type: 'manual', branches: ['main'] }];
    if (kind === 'filtered-schedule') data.pipeline.spec.triggers = [{ type: 'schedule', cron: '0 1 * * *', paths: ['src/**'] }];
    if (kind === 'rollout') data.pipeline.spec.stages[0].rollout = json('test/fixtures/cicd/valid/ci-pipeline-canary.json').spec.stages[1].rollout;
    if (kind === 'protected') data.environments[0].spec.secrets = [{ name: 'TOKEN', ref: 'vault://fixture/token' }];
    if (kind === 'cycle') data.pipeline.spec.stages[0].jobs[0].depends_on = ['test'];
    if (kind === 'unknown-stage') data.pipeline.spec.stages[0].depends_on = ['absent'];
    if (kind === 'helper-collision') data.bindings.gates.test = data.bindings.gates['verify-gate-1'];
    let called = false;
    expect(() => renderWithConstraints(data.pipeline, data.environments, registry, () => { called = true; return ''; }, data.options)).toThrow();
    expect(called).toBe(false);
  });
  it('rejects a coordinated gate checkout substitution absent from the reviewed pins', () => {
    const data = fixture(provider);
    data.bindings.gates['verify-gate-1'].checkout.uses = 'unreviewed/action@' + 'a'.repeat(40);
    expect(() => render(data)).toThrow('reviewed pin manifest');
  });
  it('rejects mutated reviewed inputs and binds receipt digests to the reviewed template and pins', () => {
    const data = fixture(provider);
    expect(() => render(data, (p, e, b) => { p.metadata.name = 'changed'; return lowerJobExecution(p, e, b); })).toThrow('mutated');
    const first = render(data).receipt;
    data.options.template += '\nreviewed revision\n'; data.options.pins += '\n# reviewed pins\n';
    const next = render(data).receipt;
    expect(next.template_digest).not.toBe(first.template_digest);
    expect(next.pin_digest).not.toBe(first.pin_digest);
    expect(next.output_digest).toBe(first.output_digest);
  });
});
