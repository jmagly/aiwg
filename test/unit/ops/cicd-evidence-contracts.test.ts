/** Execute the authored verification predicates against inert evidence; no pipelines or network. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { buildOpsSchemaRegistry, validateOpsTemplateFile } from '../../../tools/validation/ops-template-conformance.mjs';

const root = process.cwd();
const bundle = join(root, 'agentic/code/frameworks/cicd-complete');
const fixtures = join(root, 'test/fixtures/cicd/capabilities');
const fixture = (name: string): any => JSON.parse(readFileSync(join(fixtures, `${name}.json`), 'utf8'));
const capability = (name: string): any => yaml.load(readFileSync(join(bundle, `capabilities/ci-${name}.yaml`), 'utf8'));

function verify(name: string, evidence: any): boolean {
  // Extract the literal jq program, not a shell invocation with interpolated data.
  const command = capability(name).spec.verification.command as string;
  const match = /^jq -e '([\s\S]+)' '\{\{ evidence_path \}\}'$/.exec(command);
  expect(match, command).not.toBeNull();
  const result = spawnSync('jq', ['-e', match![1]!], {
    input: JSON.stringify(evidence), encoding: 'utf8', timeout: 10_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).not.toContain('compile error');
  return result.status === 0 && result.stdout.trim() === 'true';
}

const cases = [
  ['install-dependencies', 'install'], ['install-dependencies', 'native-feature'],
  ['build', 'build'], ['verify-source', 'verify-source'],
  ['runner-diagnostics', 'runner-diagnostics'], ['evidence-trace', 'evidence-trace'],
  ['test', 'test'], ['coverage', 'coverage'],
] as const;

describe('CI capability evidence contracts (#4476, #4481)', () => {
  it.each(cases)('%s accepts complete %s evidence and rejects missing/unbound evidence', (name, file) => {
    const good = fixture(file);
    expect(verify(name, good)).toBe(true);
    for (const bad of [{}, { ...good, inputs_verified: false }, { ...good, revision: 'wrong' }]) {
      expect(verify(name, bad)).toBe(false);
    }
  });

  it('maps all nine locked installs, two native installs and seven builds with explicit inputs', () => {
    const mappings = fixture('operation-mappings');
    expect(mappings.filter((m: any) => m.operation === 'npm ci')).toHaveLength(9);
    expect(mappings.filter((m: any) => m.operation === 'npm run features:sqlite')).toHaveLength(2);
    expect(mappings.filter((m: any) => m.capability === 'ci-build')).toHaveLength(7);
    expect(new Set(mappings.map((m: any) => `${m.job}:${m.operation}`)).size).toBe(18);
    const registry = buildOpsSchemaRegistry(root);
    for (const mapping of mappings) {
      const name = mapping.capability.slice(3);
      const evidence = fixture(mapping.evidence_fixture.replace('.json', ''));
      if (name === 'build') evidence.inputs.target = evidence.target = mapping.operation.slice(8);
      const doc = capability(name);
      for (const input of doc.spec.inputs.filter((input: any) => input.required)) {
        expect(evidence.inputs, `${mapping.job}.${input.name}`).toHaveProperty(input.name);
      }
      expect(validateOpsTemplateFile(registry.capabilities.get(mapping.capability), registry).valid).toBe(true);
      expect(verify(name, evidence), mapping.job).toBe(true);
    }
    const script = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts['features:sqlite'];
    expect(script).toBe('npm install --no-save --save-dev --package-lock=false --min-release-age=0 better-sqlite3@12.8.0');
  });

  it('rejects lock mutation, floating installs, runtime mismatch and missing dependency identity', () => {
    for (const [key, value] of [
      ['lock_after', 'changed'], ['manifest_after', 'changed'], ['frozen_install', false],
      ['runtime_verified', false], ['package_manager_verified', false], ['dependency_digest', null],
      ['lock_verified', false], ['exit_code', 1],
    ]) expect(verify('install-dependencies', { ...fixture('install'), [key as string]: value })).toBe(false);
  });

  it('maps source verification, four advisory observations and trace collection to distinct contracts', () => {
    const mappings = fixture('observation-mappings');
    expect(mappings).toHaveLength(6);
    expect(mappings.filter((m: any) => m.capability === 'ci-runner-diagnostics')).toHaveLength(4);
    expect(mappings.filter((m: any) => m.capability === 'ci-verify-source')).toHaveLength(1);
    expect(mappings.filter((m: any) => m.capability === 'ci-evidence-trace')).toHaveLength(1);
    for (const mapping of mappings) {
      const name = mapping.capability.slice(3);
      const evidence = fixture(mapping.evidence_fixture.replace('.json', ''));
      for (const input of capability(name).spec.inputs.filter((input: any) => input.required)) {
        expect(evidence.inputs).toHaveProperty(input.name);
      }
      expect(verify(name, evidence)).toBe(true);
    }
  });

  it('preserves exact native feature versions, script flags and backend load/ABI checks', () => {
    for (const [key, value] of [
      ['version', '^12.8.0'], ['version', '12.9.0'], ['script', 'install-latest'],
      ['script_verified', false], ['backend_load_verified', false], ['abi_verified', false],
    ]) {
      const evidence = fixture('native-feature');
      evidence.feature[key as string] = value;
      expect(verify('install-dependencies', evidence)).toBe(false);
    }
    expect(verify('install-dependencies', { ...fixture('native-feature'), base_install_verified: false })).toBe(false);
  });

  it('requires actual declared build artifacts and verified immutable build inputs', () => {
    for (const [key, value] of [
      ['artifacts', []], ['artifacts_verified', false], ['dependency_verified', false],
      ['script_verified', false], ['runtime_verified', false], ['lock_after', 'changed'],
      ['build_seconds', -1], ['build_seconds', null], ['exit_code', 1],
    ]) expect(verify('build', { ...fixture('build'), [key as string]: value })).toBe(false);
    for (const patch of [{ path: 'stale.js' }, { digest: 'invalid' }, { size_bytes: 0 }]) {
      const evidence = fixture('build');
      Object.assign(evidence.artifacts[0], patch);
      expect(verify('build', evidence)).toBe(false);
    }
  });

  it('hard-fails source signature, identity, event, trust and incomplete-range violations', () => {
    for (const [key, value] of [
      ['signature_verified', false], ['trust_policy_verified', false], ['range_verified', false],
      ['author', 'intruder'], ['committer', 'intruder'], ['commits', []], ['exit_code', 1],
    ]) expect(verify('verify-source', { ...fixture('verify-source'), [key as string]: value })).toBe(false);
    const evidence = fixture('verify-source');
    evidence.inputs.event_revision = 'e'.repeat(40);
    expect(verify('verify-source', evidence)).toBe(false);
    for (const patch of [{ signer_fingerprint: 'D'.repeat(40) }, { signature_verified: false }, { author: 'intruder' }]) {
      const range = fixture('verify-source');
      range.commits.push({ ...range.commits[0], revision: 'e'.repeat(40), ...patch });
      expect(verify('verify-source', range)).toBe(false);
    }
    const subkey = fixture('verify-source');
    Object.assign(subkey.commits[0], { signer_fingerprint: 'D'.repeat(40),
      primary_key_verified: true, primary_fingerprint: subkey.allowed_fingerprints[0] });
    expect(verify('verify-source', subkey)).toBe(true);
  });

  it('accepts advisory unavailability while rejecting incomplete or unbounded collection', () => {
    expect(fixture('runner-diagnostics').observations[1].exit_code).toBe(1);
    for (const [key, value] of [
      ['output_bytes', 65537], ['redacted', false], ['bounds_enforced', false],
      ['observations', []], ['probe_allowlist_verified', false], ['advisory', false],
    ]) expect(verify('runner-diagnostics', { ...fixture('runner-diagnostics'), [key as string]: value })).toBe(false);
    for (const timeout of [0, 61, null]) {
      const evidence = fixture('runner-diagnostics');
      evidence.inputs.timeout_seconds = timeout;
      expect(verify('runner-diagnostics', evidence)).toBe(false);
    }
  });

  it.each(['FAIL', 'NOT-EXPRESSIBLE'])('collects %s as data without creating a passing gate', verdict => {
    const evidence = { ...fixture('evidence-trace'), verdict, gate_value: 0, exit_code: 1 };
    evidence.cases[0].verdict = verdict;
    expect(verify('evidence-trace', evidence)).toBe(true);
    expect(verify('evidence-trace', { ...evidence, gate_value: 1 })).toBe(false);
    expect(verify('test', evidence)).toBe(false);
  });

  it('rejects unsupported PASS, missing trace reports and unsafe trace collection', () => {
    for (const patch of [{ exit_code: 1 }, { report_verified: false }, { verdict: 'SKIP' },
      { report_digest: null }, { trace_digest: null }, { output_bytes: 9000 }, { redacted: false }]) {
      expect(verify('evidence-trace', { ...fixture('evidence-trace'), ...patch })).toBe(false);
    }
    const mixed = fixture('evidence-trace');
    mixed.cases.push({ ...mixed.cases[0], id: 'unsupported', verdict: 'NOT-EXPRESSIBLE' });
    expect(verify('evidence-trace', mixed)).toBe(false);
    mixed.verdict = 'NOT-EXPRESSIBLE';
    mixed.gate_value = 0;
    expect(verify('evidence-trace', mixed)).toBe(true);
    mixed.cases.push({ ...mixed.cases[0], id: 'failure', verdict: 'FAIL' });
    expect(verify('evidence-trace', mixed)).toBe(false);
    mixed.verdict = 'FAIL';
    expect(verify('evidence-trace', mixed)).toBe(true);
  });

  it('blocks empty, missing, stale or failed test reports, even with a zero outer exit', () => {
    for (const patch of [{ tests_total: 0 }, { tests_failed: 1 }, { reports: [] },
      { exit_code: 1 }, { report_verified: false }, { report_path: null }]) {
      expect(verify('test', { ...fixture('test'), ...patch })).toBe(false);
    }
    for (const patch of [{ exit_code: 1 }, { tests_failed: 1 }, { verified: false },
      { revision: 'stale' }, { digest: null }, { adapter: 'unknown' }, { tests_total: 0 }]) {
      const evidence = fixture('test');
      Object.assign(evidence.reports[0], patch);
      expect(verify('test', evidence)).toBe(false);
    }
  });

  it('requires reports from every composite suite and consistent actual totals', () => {
    const evidence = fixture('test');
    evidence.inputs.expected_suites.push('integration');
    expect(verify('test', evidence)).toBe(false);
    evidence.reports.push({ ...evidence.reports[0], suite: 'integration' });
    expect(verify('test', evidence)).toBe(false);
    evidence.tests_total = 6;
    expect(verify('test', evidence)).toBe(true);
    evidence.reports[1].suite = 'unit';
    expect(verify('test', evidence)).toBe(false);
  });

  it('keeps verified prerequisite absence visible and never passes a skipped suite', () => {
    const evidence = fixture('test');
    evidence.inputs.prerequisite_probe = { id: 'user-namespace' };
    expect(verify('test', evidence)).toBe(false);
    evidence.prerequisite_probe = { id: 'user-namespace', status: 'present', verified: true,
      revision: evidence.revision, digest: evidence.report_digest };
    expect(verify('test', evidence)).toBe(true);
    evidence.prerequisite_probe.status = 'absent';
    evidence.inputs.not_applicable = { policy_ref: 'policy:sandbox', reason: 'user namespaces unavailable' };
    Object.assign(evidence, { outcome: 'NOT_APPLICABLE', tests_total: null, tests_failed: null, report_path: null });
    expect(verify('test', evidence)).toBe(false);
    expect(evidence.prerequisite_probe.status).toBe('absent');
    expect(evidence.tests_total).toBeNull();
    expect(verify('test', { ...evidence, outcome: 'PASS', tests_total: 1, tests_failed: 0 })).toBe(false);
  });

  it('requires requested coverage reports and preserves in-command threshold failures', () => {
    const evidence = fixture('test');
    evidence.inputs.coverage = { slices: ['unit-lines'] };
    expect(verify('test', evidence)).toBe(false);
    evidence.coverage_reports = [{ slice: 'unit-lines', suite: 'unit', metric: 'lines',
      revision: evidence.revision, path: 'coverage.json', digest: evidence.report_digest,
      verified: true, threshold_exit_code: 0 }];
    expect(verify('test', evidence)).toBe(true);
    evidence.coverage_reports[0].threshold_exit_code = 1;
    expect(verify('test', evidence)).toBe(false);
  });

  it('binds coverage to the exact successful suite, slice, metric, revision and reports', () => {
    for (const patch of [{ coverage_percent: null }, { coverage_percent: -1 }, { coverage_percent: 101 },
      { coverage_percent: '80' }, { test_report_verified: false }, { coverage_report_verified: false },
      { suite_exit_code: 1 }, { suite_outcome: 'NOT_APPLICABLE' }, { tests_total: 0 },
      { suite: 'wrong' }, { slice: 'wrong' }, { metric: 'wrong' }, { report_path: 'stale' },
      { test_report_digest: 'wrong' }, { report_digest: null }]) {
      expect(verify('coverage', { ...fixture('coverage'), ...patch })).toBe(false);
    }
  });
});
