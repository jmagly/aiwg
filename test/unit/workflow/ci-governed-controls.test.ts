/** Offline reviewed previews, not workflow execution (#4476/#4477/#4478/#4481). */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { load } from 'js-yaml';
import { loadConstraintRegistry, validateConstraints, renderWithConstraints } from '../../../agentic/code/frameworks/cicd-complete/validators/constraints.mjs';
import { resolveJobExecution } from '../../../agentic/code/frameworks/cicd-complete/validators/job-execution.mjs';
import { buildOpsSchemaRegistry, validateOpsArtifact } from '../../../tools/validation/ops-template-conformance.mjs';

const root = path.resolve(__dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const json = (file: string) => JSON.parse(read(file));
const base = 'test/fixtures/cicd/governed-controls';
const registry = loadConstraintRegistry();
const source = json('test/fixtures/cicd/job-execution/source.json');
const providers = ['gitea-actions', 'github-actions'];
function fixture(provider = providers[0]) {
  return { pipeline: json(`${base}/${provider}-pipeline.json`), environments: json(`${base}/environments.json`),
    bindings: json(`${base}/${provider}-bindings.json`), workflow: load(read(`test/fixtures/cicd/rendered/${provider}/ci-pipeline-controls.yml`)) as any };
}
const jobs = (data: ReturnType<typeof fixture>) => data.pipeline.spec.stages[0].jobs;
const audit = (data: ReturnType<typeof fixture>) => validateConstraints(data.pipeline, data.environments, registry,
  { phase: 'audit-time', executionBindings: data.bindings, workflows: [data.workflow] });

for (const provider of providers) describe(`${provider} governed preview`, () => {
  it('validates the v1 source and exact binding/input snapshot of every invocation', () => {
    const data = fixture(provider);
    expect(audit(data)).toEqual({ valid: true, diagnostics: [] });
    expect(validateOpsArtifact(data.pipeline, { registry: buildOpsSchemaRegistry(root) }).diagnostics).toEqual([]);
    for (const job of jobs(data)) for (const step of job.steps) {
      const bound = data.bindings.capabilities[`${job.id}/${step.id}`];
      expect(bound.capability).toBe(step.capability);
      expect(bound.inputs).toEqual(step.inputs);
      const capability: any = load(read(`agentic/code/frameworks/cicd-complete/capabilities/${step.capability}.yaml`));
      expect(bound.version).toBe(capability.spec.version);
      for (const input of capability.spec.inputs.filter((i: any) => i.required)) {
        expect(step.inputs, `${job.id}/${step.id}: ${input.name}`).toHaveProperty(input.name);
      }
    }
    const project = vi.fn(() => data.workflow);
    expect(renderWithConstraints(data.pipeline, data.environments, registry, project,
      { executionBindings: data.bindings })).toBe(data.workflow);
    expect(project).toHaveBeenCalledOnce();
  });

  it('round-trips nine digest pins/timeouts, concurrency and reviewed self-hosted label identity', () => {
    const data = fixture(provider);
    const receipt = resolveJobExecution(data.pipeline, data.environments, data.bindings);
    expect(receipt.map((r: any) => r.legs.length)).toEqual([1, 4, 1, 3, 1, 1, 4, 1, 1]);
    for (const job of jobs(data)) {
      const output = data.workflow.jobs[job.id];
      const snapshot = json(`${base}/source-controls.json`).jobs[job.id];
      expect(job.timeout_minutes).toBe(snapshot['timeout-minutes']);
      expect(output['timeout-minutes']).toBe(job.timeout_minutes);
      expect(output.container).toBe(snapshot.container);
      const resolution = receipt.find((r: any) => r.job === job.id);
      expect(resolution.execution.mode).toBe('container');
      expect(resolution.execution.runtime).toBe('node 24.15.0 / npm 11.12.1');
      expect(resolution.liveRegistration).toBe('unverified');
      expect(output['runs-on']).toEqual([job.environment.name]);
    }
    const context = provider === 'gitea-actions' ? 'gitea' : 'github';
    const controls = json(`${base}/source-controls.json`);
    expect(data.workflow.concurrency).toEqual({ group: controls.concurrency.group.replaceAll('gitea.', `${context}.`), 'cancel-in-progress': true });
    expect(data.workflow.on).toEqual(controls.on);
    expect(data.workflow.jobs.build.concurrency['cancel-in-progress']).toBe(false);
  });

  it('preserves every original scoped env and event/branch predicate, plus explicit success/step timeout', () => {
    const data = fixture(provider);
    const translate = (value: any) => provider === 'github-actions' && value
      ? JSON.parse(JSON.stringify(value).replaceAll('gitea.', 'github.')) : value;
    expect(data.workflow.env).toEqual(data.pipeline.spec.env);
    for (const job of jobs(data)) {
      const original = source.jobs[job.id];
      expect(job.env).toEqual(original.env);
      expect(data.workflow.jobs[job.id].env).toEqual(job.env);
      original.steps.forEach((step: any, index: number) => {
        const id = `step-${String(index + 1).padStart(2, '0')}`;
        const descendants = job.steps.filter((s: any) => s.id === id || s.id.startsWith(id + '-'));
        expect(descendants.length, `${job.id}/${id}`).toBeGreaterThan(0);
        for (const child of descendants) {
          if (step.env) expect(child.env).toEqual(translate(step.env));
          if (step.if) expect(child.if).toBe(translate(`\${{ ${step.if} }}`));
        }
      });
    }
    expect(data.workflow.jobs.build.if).toBe('${{ success() }}');
    expect(data.workflow.jobs.test.steps.find((s: any) => s.id === 'step-44')['timeout-minutes']).toBe(4);
    const identity = jobs(data)[0].steps.find((s: any) => s.capability === 'ci-verify-source');
    expect(identity.inputs.scope).toBe('push-range');
    expect(identity.inputs.before_revision).toContain('.event.before');
    expect(identity.inputs.event_revision).toContain('.event.after');
    expect(jobs(data)[0].steps[0].inputs.fetch_depth).toBe(0);
  });

  it('binds eleven standalone installs and seven builds separately, retaining exact SQLite policy', () => {
    const data = fixture(provider);
    const mappings = json('test/fixtures/cicd/capabilities/operation-mappings.json');
    expect(mappings).toHaveLength(18);
    for (const mapping of mappings) {
      const job = jobs(data).find((j: any) => j.id === mapping.job);
      const step = job.steps.find((s: any) => data.bindings.capabilities[`${job.id}/${s.id}`].operation === mapping.operation);
      expect(step.capability).toBe(mapping.capability);
      expect(step.inputs.lock_digest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(step.inputs.runtime_evidence).toBe('ci-evidence/runtime.json');
      if (mapping.capability === 'ci-build') {
        expect(step.inputs.artifacts.length).toBeGreaterThan(0);
        expect(step.inputs.dependency_evidence).toBe('ci-evidence/install.json');
      } else {
        expect(step.inputs.package_manager).toEqual({ name: 'npm', version: '11.12.1' });
        if (mapping.operation.includes('features:sqlite')) {
          expect(step.inputs.feature).toEqual({ script: 'features:sqlite', package: 'better-sqlite3', version: '12.8.0' });
          const bound = data.bindings.capabilities[`${job.id}/${step.id}`];
          expect(bound.native_script).toBe(json('package.json').scripts['features:sqlite']);
          expect(bound.checks).toContain('load and ABI probe');
        } else expect(step.inputs.mode).toBe('locked');
      }
    }
    const steps = jobs(data)[0].steps;
    expect(steps.filter((s: any) => s.id.startsWith('step-36-')).map((s: any) => s.capability))
      .toEqual(['ci-install-dependencies', 'ci-build', 'ci-lint', 'ci-test', 'ci-test']);
    expect(jobs(data).find((j: any) => j.id === 'release-discovery').steps.filter((s: any) => s.id.startsWith('step-04-'))).toHaveLength(4);
  });

  it('binds all six observations and both sandbox probes without replacing substantive gates', () => {
    const data = fixture(provider);
    const steps = jobs(data).flatMap((j: any) => j.steps);
    expect(steps.filter((s: any) => s.capability === 'ci-runner-diagnostics' && !s.id.endsWith('probe'))).toHaveLength(4);
    expect(steps.filter((s: any) => s.capability === 'ci-verify-source')).toHaveLength(1);
    expect(steps.filter((s: any) => s.capability === 'ci-evidence-trace')).toHaveLength(1);
    expect(data.bindings.gate_observations.trace.field).toBe('gate_value');
    expect(data.bindings.gate_observations.trace.pack).toBe('aiwg:cicd-complete/evidence-verdict');
    for (const job of jobs(data).filter((j: any) => ['test', 'test-shards'].includes(j.id))) {
      const index = job.steps.findIndex((s: any) => s.inputs.prerequisite_probe);
      expect(job.steps[index - 1].inputs.probes).toEqual(['user-namespace']);
      const probe = data.bindings.capabilities[`${job.id}/${job.steps[index - 1].id}`].outputs.prerequisite_evidence;
      expect(probe.path).toBe(job.steps[index].inputs.prerequisite_probe.evidence_path);
      expect(probe.revision).toBe(job.steps[index].inputs.revision);
      expect(job.steps[index].inputs.command).not.toContain('exit 0');
      expect(job.steps[index].inputs.not_applicable.policy_ref).toBe('operator-policy:sandbox-prerequisite');
    }
    expect(JSON.stringify(data.workflow)).not.toContain('continue-on-error');
  });

  it('binds all four coverage roles and each measured report/suite/metric/slice without inventing enforcement totals', () => {
    const data = fixture(provider);
    const steps = jobs(data)[0].steps;
    expect(data.bindings.coverage_roles.map((r: any) => r.id)).toEqual(['testing-quality', 'audit-foundations', 'enforcement', 'orchestration-changed']);
    const enforcement = steps.find((s: any) => s.id === 'step-19-enforcement');
    expect(enforcement.capability).toBe('ci-lint');
    expect(enforcement.inputs).not.toHaveProperty('expected_suites');
    const coverage = steps.filter((s: any) => s.capability === 'ci-coverage');
    expect(coverage).toHaveLength(4);
    expect(data.bindings.gate_observations.coverage).toHaveLength(4);
    expect(new Set(coverage.map((s: any) => s.inputs.slice)).size).toBe(4);
    for (const step of coverage) {
      const gate = data.bindings.gate_observations.coverage.find((g: any) => g.source === `test/${step.id}`);
      expect(gate).toMatchObject({ suite: step.inputs.suite, test_report: step.inputs.test_report,
        coverage_report: step.inputs.coverage_report, metric: step.inputs.metric, slice: step.inputs.slice,
        gate_slice: 'coverage', field: 'coverage_percent', pack: 'aiwg:cicd-complete/coverage-floor' });
      expect(step.inputs.test_report_digest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(steps.some((s: any) => s.capability === 'ci-test' && s.inputs.expected_suites.includes(step.inputs.suite)
        && s.inputs.coverage.slices.includes(step.inputs.slice))).toBe(true);
    }
  });

  it('projects separate evidence gates after all source jobs, using retained immutable reports rather than collector exit', () => {
    const data = fixture(provider);
    const helpers = Object.entries(data.bindings.gates) as [string, any][];
    expect(helpers).toHaveLength(5);
    const upload = jobs(data)[0].steps.find((s: any) => s.id === 'step-32');
    expect(upload.inputs.artifacts).toContain('ci-evidence/');
    for (const [index, [id, binding]] of helpers.entries()) {
      const helper = data.workflow.jobs[id];
      expect(helper.needs).toEqual(jobs(data).map((job: any) => job.id));
      expect(helper.if).toBe('${{ always() }}');
      expect(helper.steps[0].with['persist-credentials']).toBe(false);
      const pins = read(`agentic/code/extensions/cicd-${provider.split('-')[0]}-actions/templates/ci-action-pins.txt`);
      expect(pins).toContain(helper.steps[0].uses.replace('@', ' '));
      expect(helper.steps[1].run).toBe('node ci/gate.mjs');
      expect(JSON.parse(helper.steps[1].env.CI_GATE)).toEqual(data.pipeline.spec.gates[index]);
      expect(helper.steps[1].env.CI_GATE_BINDING).toBe(binding.selector);
      expect(binding.collector_exit_is_verdict).toBe(false);
      expect(binding.artifact_ref).toBe(upload.inputs.destination_ref);
      expect(binding.missing_or_invalid).toBe('HOLD; nonzero gate exit');
    }
    expect(helpers.map(([, b]) => b.selector)).toEqual(['trace', ...data.bindings.gate_observations.coverage.map((s: any) => `coverage:${s.slice}`)]);
    for (const mode of ['missing', 'selector', 'command', 'runtime', 'needs', 'suppress', 'scalar']) {
      const changed = fixture(provider); const gate = changed.workflow.jobs['verify-gate-1'];
      if (mode === 'missing') delete changed.workflow.jobs['verify-gate-1'];
      if (mode === 'selector') gate.steps[1].env.CI_GATE_BINDING = 'unknown';
      if (mode === 'command') gate.steps[1].run = 'node ci/collector.mjs';
      if (mode === 'runtime') gate.container = 'node:latest';
      if (mode === 'needs') gate.needs = [];
      if (mode === 'suppress') gate['continue-on-error'] = true;
      if (mode === 'scalar') changed.bindings.gate_observations.trace.field = 'exit_code';
      expect(() => audit(changed)).toThrow('gate');
    }
    const coverageOnly = fixture(provider);
    delete coverageOnly.bindings.gate_observations.trace; delete coverageOnly.bindings.gates['verify-gate-1'];
    coverageOnly.pipeline.spec.gates.shift(); delete coverageOnly.workflow.jobs['verify-gate-1'];
    expect(audit(coverageOnly).valid).toBe(true);
  });
});

describe('controlled preview tampering and unsupported execution', () => {
  it.each(['workflow-env', 'concurrency-group', 'cancel', 'job-if', 'job-timeout', 'job-concurrency', 'step-if', 'step-timeout', 'failure-suppression', 'job-suppression', 'history', 'source-env'])('rejects %s drift', mode => {
    const data = fixture(); const job = data.workflow.jobs.test;
    if (mode === 'workflow-env') data.workflow.env.AIWG_EVENT_SHA = 'stale';
    if (mode === 'concurrency-group') data.workflow.concurrency.group = 'all';
    if (mode === 'cancel') data.workflow.concurrency['cancel-in-progress'] = false;
    if (mode === 'job-if') delete data.workflow.jobs.build.if;
    if (mode === 'job-timeout') delete job['timeout-minutes'];
    if (mode === 'job-concurrency') delete data.workflow.jobs.build.concurrency;
    if (mode === 'step-if') delete job.steps.find((s: any) => s.id === 'step-32').if;
    if (mode === 'step-timeout') delete job.steps.find((s: any) => s.id === 'step-44')['timeout-minutes'];
    if (mode === 'failure-suppression') job.steps[4]['continue-on-error'] = true;
    if (mode === 'job-suppression') job['continue-on-error'] = true;
    if (mode === 'history') job.steps[0].env.CI_INPUTS = JSON.stringify({ ...JSON.parse(job.steps[0].env.CI_INPUTS), fetch_depth: 1 });
    if (mode === 'source-env') job.steps.find((s: any) => s.id === 'step-02').env.AIWG_PUSH_AFTER = 'stale';
    expect(() => audit(data)).toThrow();
  });

  it.each(['mode', 'runtime', 'image'])('rejects %s inventory substitution at the exact policy location', key => {
    const data = fixture(); data.bindings.registrations[0].execution[key] = 'substituted';
    expect(() => audit(data)).toThrow();
  });

  it('permits only an explicitly reviewed trusted attested-host policy with matching inventory', () => {
    const data = fixture();
    const execution = { mode: 'host', runtime: 'node 24.15.0 / npm 11.12.1',
      attestation_ref: 'operator-policy:host-runtime', attestation_digest: 'sha256:' + 'a'.repeat(64) };
    data.environments[0].spec.execution = execution;
    data.bindings.registrations[0].execution = { ...execution };
    delete data.workflow.jobs.test.container;
    for (const id of Object.keys(data.bindings.gates)) delete data.workflow.jobs[id].container;
    expect(audit(data).valid).toBe(true);
    data.bindings.registrations[0].execution.attestation_digest = 'sha256:' + 'b'.repeat(64);
    expect(() => audit(data)).toThrow('/spec/execution/attestation_digest');
    data.bindings.registrations[0].execution = { ...execution };
    data.bindings.registrations[0].trust = 'untrusted';
    expect(() => audit(data)).toThrow('trusted');
    delete data.environments[0].spec.execution.attestation_ref;
    expect(registry.validateEnvironment(data.environments[0])).toBe(false);
  });

  it('blocks unreviewed provider contexts and reserved env at workflow scope', () => {
    const data = fixture('github-actions');
    data.pipeline.spec.concurrency.group = '${{ gitea.ref }}';
    expect(() => audit(data)).toThrow('/spec/concurrency/group');
    const other = fixture(); other.pipeline.spec.env.CI_INPUTS = '{}';
    expect(() => audit(other)).toThrow('reserved');
    const dynamic = fixture(); dynamic.environments[0].spec.execution.runtime = '${{ env.RUNTIME }}';
    expect(() => audit(dynamic)).toThrow('/spec/execution/runtime');
  });

  it('blocks coordinated shallow-checkout changes and changed accepted input snapshots before projection', () => {
    const data = fixture();
    jobs(data)[0].steps[0].inputs.fetch_depth = 1;
    data.bindings.capabilities['test/step-01'].inputs.fetch_depth = 1;
    expect(() => resolveJobExecution(data.pipeline, data.environments, data.bindings)).toThrow('/jobs/test/steps/step-02/inputs/scope');
    const other = fixture();
    other.bindings.capabilities['test/step-03'].inputs.lock_digest = 'sha256:' + 'e'.repeat(64);
    expect(() => resolveJobExecution(other.pipeline, other.environments, other.bindings)).toThrow('reviewed capability binding mismatch');
  });

  it.each([0, -1, 1.5, '10'])('rejects nonpositive or noninteger timeout %j', value => {
    const data = fixture(); jobs(data)[0].steps[0].timeout_minutes = value;
    expect(registry.validatePipeline(data.pipeline)).toBe(false);
  });

  it('checks legacy capability controls and explicit false without ordered steps', () => {
    const data = fixture(); const job = jobs(data).at(-1); const output = data.workflow.jobs.build;
    // Exercise the legacy unversioned preview contract, which permits unrelated
    // inert helpers and partial capability plans. Direct lowering requires a full plan.
    delete data.bindings.apiVersion; delete data.bindings.kind; delete data.bindings.render_contract;
    delete data.bindings.gates;
    Object.assign(job, { capability: job.steps[2].capability, inputs: job.steps[2].inputs });
    delete job.steps; output.steps = [output.steps[2]];
    expect(audit(data).valid).toBe(true);
    output.if = '${{ always() }}';
    expect(() => audit(data)).toThrow('/jobs/build/if');
  });

  it('checks an opted-in execution policy and workflow controls on a sole legacy capability', () => {
    const data = fixture(); const job = jobs(data)[0]; const output = data.workflow.jobs.test;
    // Exercise the legacy unversioned preview contract, which permits unrelated
    // inert helpers and partial capability plans. Direct lowering requires a full plan.
    delete data.bindings.apiVersion; delete data.bindings.kind; delete data.bindings.render_contract;
    delete data.bindings.gates;
    Object.assign(job, { capability: job.steps[3].capability, inputs: job.steps[3].inputs });
    delete job.steps; delete job.environment; data.pipeline.spec.environments = ['aiwg-ci'];
    data.pipeline.spec.stages[0].jobs = [job]; output.steps = [output.steps[3]];
    expect(audit(data).valid).toBe(true);
    delete output['timeout-minutes'];
    expect(() => audit(data)).toThrow('/jobs/test/timeout-minutes');
    output['timeout-minutes'] = job.timeout_minutes;
    delete data.pipeline.spec.env; delete data.pipeline.spec.concurrency; delete data.workflow.env; delete data.workflow.concurrency;
    const project = vi.fn(() => []);
    expect(() => renderWithConstraints(data.pipeline, data.environments, registry, project,
      { executionBindings: data.bindings })).toThrow('workflow preview');
  });
});
