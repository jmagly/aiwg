import { childTempEnv } from '../../helpers/child-temp-env.mjs';
/** Reviewed local adapter boundary; no CI pipeline, network or user HOME writes. */
import { readFileSync, writeFileSync, mkdtempSync, rmSync, cpSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { load } from 'js-yaml';
import { lowerJobExecution } from '../../../agentic/code/frameworks/cicd-complete/validators/job-execution.mjs';
import { loadConstraintRegistry, renderWithConstraints } from '../../../agentic/code/frameworks/cicd-complete/validators/constraints.mjs';
import { bindingDigest, preflightRuntimeBindings, runBoundCapability } from '../../../agentic/code/frameworks/cicd-complete/validators/runtime-bindings.mjs';
import { buildOpsSchemaRegistry } from '../../../tools/validation/ops-template-conformance.mjs';

const root = process.cwd();
const source = path.join(root, 'test/fixtures/cicd/runtime-adapters');
const registry = buildOpsSchemaRegistry(root);
const contracts = loadConstraintRegistry();
const { validateBindings } = contracts;
const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const workspace = mkdtempSync(path.join(tmpdir(), 'ci-binding-test-')); temporary.push(workspace);
  cpSync(source, workspace, { recursive: true });
  const bindings = JSON.parse(readFileSync(path.join(workspace, 'bindings.json'), 'utf8'));
  return { workspace, bindings };
}
function run(data: ReturnType<typeof fixture>, extra = {}) {
  const binding = data.bindings.capabilities['lint/check'];
  return runBoundCapability(data.bindings, 'lint/check', registry, { workspace: data.workspace, validateBindings,
    capability: binding.capability, inputs: binding.inputs, ...extra });
}
function implementation(data: ReturnType<typeof fixture>, code: string) {
  writeFileSync(path.join(data.workspace, 'lint.mjs'), code);
  data.bindings.capabilities['lint/check'].implementation.digest = bindingDigest(code);
}

describe('CIRuntimeBindings v1', () => {
  it('validates the clean fixture, runs real local lint and the installed jq predicate, and retains digest evidence', () => {
    const data = fixture();
    expect(preflightRuntimeBindings(data.bindings, registry, { workspace: data.workspace, validateBindings })).toEqual({ valid: true, diagnostics: [] });
    const pipeline = JSON.parse(readFileSync(path.join(data.workspace, 'pipeline.json'), 'utf8'));
    const environment = JSON.parse(readFileSync(path.join(data.workspace, 'environment.json'), 'utf8'));
    const preview = renderWithConstraints(pipeline, [environment], contracts,
      (p: any, e: any) => lowerJobExecution(p, e, data.bindings), { executionBindings: data.bindings });
    const step = (load(preview) as any).jobs.lint.steps[0];
    expect(step.run).toBe('node capability.mjs');
    const child = spawnSync(process.execPath, ['capability.mjs'], { cwd: data.workspace,
      env: { ...childTempEnv(), PATH: process.env.PATH, HOME: data.workspace, AIWG_ROOT: root, ...step.env },
      encoding: 'utf8', timeout: 10000 });
    expect(child.status, child.stderr).toBe(0);
    const result = JSON.parse(child.stdout);
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    expect(result.verification).toBe('installed OpsCapability jq predicate');
    const bytes = readFileSync(path.join(data.workspace, result.evidence.path));
    expect(result.evidence.digest).toBe(bindingDigest(bytes));
    expect(JSON.parse(bytes.toString())).toMatchObject({ exit_code: 0, diagnostics: [], inputs: data.bindings.capabilities['lint/check'].inputs });
    expect(run(data).diagnostics[0]).toContain('already exists');
  });
  it.each(['version', 'input', 'implementation', 'definition', 'digest', 'fixture', 'schema', 'capability', 'adapter', 'adapter-path', 'adapter-digest', 'adapter-command'])('rejects missing/invalid %s before execution', issue => {
    const data = fixture(); const binding = data.bindings.capabilities['lint/check'];
    if (issue === 'adapter') delete data.bindings.adapter;
    if (issue === 'adapter-path') { data.bindings.adapter.path = 'absent.mjs'; data.bindings.capability_command = 'node absent.mjs'; }
    if (issue === 'adapter-digest') data.bindings.adapter.digest = `sha256:${'0'.repeat(64)}`;
    if (issue === 'adapter-command') data.bindings.capability_command = 'true';
    if (issue === 'version') binding.version = '9.0.0';
    if (issue === 'input') delete binding.inputs.command;
    if (issue === 'implementation') delete binding.implementation;
    if (issue === 'definition') binding.implementation.definition_digest = `sha256:${'0'.repeat(64)}`;
    if (issue === 'digest') binding.implementation.digest = `sha256:${'0'.repeat(64)}`;
    if (issue === 'fixture') data.bindings.fixture_only = true;
    if (issue === 'schema') data.bindings.apiVersion = 'cicd.aiwg.io/v2';
    if (issue === 'capability') binding.capability = 'missing';
    expect(preflightRuntimeBindings(data.bindings, registry, { workspace: data.workspace, validateBindings }).valid).toBe(false);
    expect(run(data).exitCode).toBe(1);
    expect(existsSync(path.join(data.workspace, 'ci-evidence/lint.json'))).toBe(false);
  });
  it('rejects invocation substitution, unsupported retry and missing implementation files', () => {
    const data = fixture();
    expect(run(data, { inputs: { command: 'true' } }).exitCode).toBe(1);
    expect(run(data, { retry: { max_attempts: 2, backoff: '1s' } }).diagnostics[0]).toContain('retry unsupported');
    data.bindings.capabilities['lint/check'].implementation.path = 'absent.mjs';
    expect(run(data).diagnostics[0]).toContain('/implementation/path');
  });
  it.each(['missing', 'invalid', 'wrong-inputs', 'bad-predicate', 'missing-report', 'bad-digest', 'missing-normalized-report', 'revision'])('rejects %s evidence even when implementation exits zero', kind => {
    const data = fixture();
    const evidence: any = { inputs: data.bindings.capabilities['lint/check'].inputs, revision: 'a'.repeat(40), exit_code: 0, diagnostics: [] };
    if (kind === 'wrong-inputs') evidence.inputs = {};
    if (kind === 'revision') evidence.revision = 'b'.repeat(40);
    if (kind === 'missing-normalized-report') Object.assign(evidence, { report_path: 'missing.json', report_digest: `sha256:${'0'.repeat(64)}` });
    if (kind === 'bad-predicate') evidence.exit_code = 9;
    if (kind === 'missing-report') evidence.files = [{ path: 'missing.json', digest: `sha256:${'0'.repeat(64)}` }];
    if (kind === 'bad-digest') evidence.files = [{ path: 'sample.mjs', digest: `sha256:${'0'.repeat(64)}` }];
    const text = kind === 'invalid' ? '{' : JSON.stringify(evidence);
    implementation(data, kind === 'missing' ? '' : `import fs from 'node:fs'; fs.writeFileSync(process.argv[3], ${JSON.stringify(text)});`);
    const result = run(data);
    expect(result.exitCode).toBe(1);
    expect(result.evidence).toBeUndefined();
  });
  it('preserves the first substantive status through a successful collection and a later failure', () => {
    const data = fixture();
    expect(run(data, { priorExitCode: 7 }).exitCode).toBe(7);
    implementation(data, 'process.exit(12)');
    expect(run(data, { priorExitCode: 7 }).exitCode).toBe(7);
    expect(run(data).exitCode).toBe(12);
    implementation(data, '');
    expect(run(data, { priorExitCode: 7 }).exitCode).toBe(7);
  });
  it('fails a real syntax error rather than accepting collector success', () => {
    const data = fixture(); writeFileSync(path.join(data.workspace, 'sample.mjs'), 'export const =');
    expect(run(data).exitCode).toBe(1);
  });
  it('rejects symlink escapes for reviewed implementations', () => {
    const data = fixture();
    symlinkSync(path.join(source, 'lint.mjs'), path.join(data.workspace, 'outside.mjs'));
    data.bindings.capabilities['lint/check'].implementation.path = 'outside.mjs';
    expect(run(data).diagnostics[0]).toContain('outside workspace');
  });
});
