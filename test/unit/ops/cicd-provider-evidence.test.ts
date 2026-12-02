/** Contract-level failure vectors against authored predicates, with no adapter or pipeline execution. */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { load } from 'js-yaml';

const root = process.cwd();
const json = (file: string) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const example = (name: string) => json(`test/fixtures/cicd/capabilities/${name}.json`);
const controls = (name: string) => json(`test/fixtures/cicd/governed-controls/${name}.json`);
function verify(capability: string, evidence: any) {
  const resource: any = load(readFileSync(path.join(root, `agentic/code/frameworks/cicd-complete/capabilities/ci-${capability}.yaml`), 'utf8'));
  const program = /^jq -e '([\s\S]+)' '\{\{ evidence_path \}\}'$/.exec(resource.spec.verification.command)![1];
  const result = spawnSync('jq', ['-e', program], { input: JSON.stringify(evidence), encoding: 'utf8', timeout: 10_000 });
  expect(result.error).toBeUndefined();
  expect(result.stderr).not.toContain('compile error');
  return result.status === 0 && result.stdout.trim() === 'true';
}

describe('provider failure evidence (#4478)', () => {
  it('requires complete checkout history only when explicitly requested, preserving legacy input compatibility', () => {
    const evidence = { resolved_revision: 'a'.repeat(40), revision_verified: true, inputs: { fetch_depth: 0 }, history_complete: true };
    expect(verify('checkout', evidence)).toBe(true);
    expect(verify('checkout', { ...evidence, history_complete: false })).toBe(false);
    expect(verify('checkout', { ...evidence, inputs: {} })).toBe(true);
    for (const fetch_depth of [-1, 0.5, '0']) expect(verify('checkout', { ...evidence, inputs: { fetch_depth } })).toBe(false);
  });

  it.each(['gitea-actions', 'github-actions'])('retains both failure uploads without converting a failed suite/trace to PASS in %s', provider => {
    const failure = controls('failure-evidence');
    const pipeline = controls(`${provider}-pipeline`);
    const steps = pipeline.spec.stages[0].jobs[0].steps;
    for (const upload of failure.uploads) {
      const source = steps.find((step: any) => step.id === upload.step);
      expect(source.capability).toBe('ci-artifact-upload');
      expect(source.if).toBe(upload.if);
      expect(source.inputs.if_no_files_found).toBe('error');
      expect(source.inputs.artifacts).toContain(source.inputs.source_status_ref);
      const evidence = { inputs: source.inputs, artifact_refs: ['fixture:retained-evidence'],
        digests_verified: true, source_status_preserved: upload.source_status_preserved,
        source_statuses: failure.substantive_statuses };
      expect(verify('artifact-upload', evidence)).toBe(true);
      expect(verify('artifact-upload', { ...evidence, source_status_preserved: false })).toBe(false);
      expect(verify('artifact-upload', { ...evidence, artifact_refs: [] })).toBe(false);
      expect(verify('artifact-upload', { ...evidence, digests_verified: false })).toBe(false);
      expect(verify('artifact-upload', { ...evidence, inputs: { ...source.inputs, if_no_files_found: 'ignore' } })).toBe(false);
    }
    const suite = example('test');
    suite.exit_code = failure.substantive_statuses['test/step-19-testing-quality'];
    expect(verify('test', suite)).toBe(false);
    const trace = example('evidence-trace');
    Object.assign(trace, failure.trace);
    trace.cases[0].verdict = 'FAIL';
    expect(verify('evidence-trace', trace)).toBe(true);
    expect(trace.gate_value).toBe(0);
    expect(verify('evidence-trace', { ...trace, gate_value: 1 })).toBe(false);
    // Native predicates are retained as data: failure leaves success() false and always() true.
    expect(steps.find((s: any) => s.id === 'step-33').if).toBe('${{ success() }}');
    expect(failure.final_job_exit).toBe(1);
  });
});

describe('prerequisite and report bindings (#4481)', () => {
  it.each(['skipped-sandbox', 'skipped-sandbox-shards'])('keeps %s absence and null skipped totals visible; unknown and unsupported never pass', file => {
    const skipped = controls(file);
    expect(skipped.outcome).toBe('NOT_APPLICABLE');
    expect(skipped.tests_total).toBeNull();
    expect(skipped.tests_failed).toBeNull();
    expect(skipped.report_path).toBeNull();
    expect(skipped.gate_observation).toBeNull();
    expect(verify('test', skipped)).toBe(false);
    const executed = example('test');
    executed.inputs.prerequisite_probe = { id: 'user-namespace' };
    executed.inputs.not_applicable = skipped.inputs.not_applicable;
    executed.prerequisite_probe = { ...skipped.prerequisite_probe, revision: executed.revision };
    for (const status of ['absent', 'unknown']) {
      executed.prerequisite_probe.status = status;
      expect(verify('test', executed)).toBe(false);
    }
    executed.prerequisite_probe.status = 'present';
    expect(verify('test', executed)).toBe(true);
    executed.prerequisite_probe.verified = false;
    expect(verify('test', executed)).toBe(false);
  });

  it.each(['gitea-actions', 'github-actions'])('requires actual suite and coverage evidence for every %s measured binding', provider => {
    const pipeline = controls(`${provider}-pipeline`);
    const steps = pipeline.spec.stages[0].jobs[0].steps;
    for (const source of steps.filter((s: any) => s.capability === 'ci-coverage')) {
      const evidence = example('coverage');
      // These are normalized evidence contract vectors; fixtures do not assert that reports executed.
      evidence.inputs = source.inputs;
      Object.assign(evidence, { revision: source.inputs.revision, test_report: source.inputs.test_report,
        test_report_digest: source.inputs.test_report_digest, report_path: source.inputs.coverage_report,
        report_adapter: source.inputs.report_adapter, suite: source.inputs.suite,
        slice: source.inputs.slice, metric: source.inputs.metric });
      expect(verify('coverage', evidence)).toBe(true);
      for (const patch of [{ test_report_verified: false }, { coverage_report_verified: false },
        { suite_exit_code: 1 }, { suite_outcome: 'NOT_APPLICABLE' }, { tests_total: 0 },
        { report_path: 'missing' }, { test_report_digest: null }, { metric: 'wrong' }, { slice: 'wrong' }]) {
        expect(verify('coverage', { ...evidence, ...patch })).toBe(false);
      }
    }
  });

  it('retains four source diagnostics as advisory data and rejects missing/invalid reports for trace gates', () => {
    const data = controls('gitea-actions-bindings');
    expect(data.contracts.diagnostic_allowlist['runner-headroom'].read_only).toBe(true);
    expect(data.contracts.diagnostic_allowlist['build-output'].paths).toEqual(['dist/', 'dist/src/']);
    const diagnostics = example('runner-diagnostics');
    expect(verify('runner-diagnostics', diagnostics)).toBe(true);
    expect(verify('test', diagnostics)).toBe(false);
    const trace = example('evidence-trace');
    for (const patch of [{ report_verified: false }, { report_path: null }, { report_digest: null }, { cases: [] }]) {
      expect(verify('evidence-trace', { ...trace, ...patch })).toBe(false);
    }
    expect(data.gate_observations.trace.invalid_evidence).toBe('no observation; HOLD');
    expect(data.contracts.evidence_verification).toContain('recompute actual report/artifact digests within workspace');
    expect(data.contracts.evidence_verification).toContain('compare input snapshot with accepted binding independently');
  });
});
