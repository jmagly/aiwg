/** ConstraintProfile contract, extension resolution and CI render guard (#4525). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Ajv from 'ajv';
import { load } from 'js-yaml';
import { getAllExtensions } from '../../../src/cli/handlers/use-additive-bundles.js';
import {
  loadConstraintRegistry, resolveEnvironmentConstraints, validateConstraints, renderWithConstraints, runConstraintValidation,
} from '../../../agentic/code/frameworks/cicd-complete/validators/constraints.mjs';

const root = path.resolve(__dirname, '../../..');
const framework = path.join(root, 'agentic/code/frameworks/cicd-complete');
const fixtures = path.join(root, 'test/fixtures/cicd/constraints');
const extension = path.join(fixtures, 'extension');
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const pipeline = () => read(path.join(root, 'test/fixtures/cicd/valid/ci-pipeline-flag.json'));
const environment = () => read(path.join(root, 'test/fixtures/cicd/valid/ci-environment.json'));
const registry = () => loadConstraintRegistry({ extensionRoots: [extension] });
function bound(enforcement = 'blocking') {
  const env = environment();
  env.spec.constraints = [{ profile: 'example:fixture', overrides: [{ id: 'example.required-input', enforcement }] }];
  return env;
}
const temporary: string[] = [];
function temporaryRegistry() {
  const directory = mkdtempSync(path.join(tmpdir(), 'ci-constraints-'));
  temporary.push(directory);
  cpSync(framework, path.join(directory, 'framework'), { recursive: true });
  cpSync(extension, path.join(directory, 'extension'), { recursive: true });
  return { root: path.join(directory, 'framework'), extensionRoots: [path.join(directory, 'extension')] };
}
afterEach(() => temporary.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

describe('ConstraintProfile and ConstraintDefinition schemas', () => {
  it.each([
    ['constraint-profile', 'extension/profiles/fixture.json', 'profile-invalid.json'],
    ['constraint-definition', 'extension/constraints/example.required-input.json', 'definition-invalid.json'],
  ])('strictly compiles %s and checks positive and negative fixtures', (name, valid, invalid) => {
    const schema = read(path.join(framework, `schemas/${name}.schema.json`));
    const validate = new Ajv({ strict: true, allErrors: true }).compile(schema);
    expect(validate(read(path.join(fixtures, valid))), JSON.stringify(validate.errors)).toBe(true);
    expect(validate(read(path.join(fixtures, invalid)))).toBe(false);
  });

  it('keeps installed enterprise definitions inactive without a profile reference', () => {
    const active = loadConstraintRegistry();
    expect(resolveEnvironmentConstraints(environment(), active)).toEqual([]);
    expect(validateConstraints(pipeline(), [environment()], active)).toEqual({ valid: true, diagnostics: [] });
  });

  it('resolves installed opt-in enterprise-cost entries without changing unprofiled environments', () => {
    const active = loadConstraintRegistry();
    const env = environment();
    env.spec.constraints = [{ profile: 'aiwg:cicd-complete/enterprise-cost' }];
    const profile = active.profiles.get('aiwg:cicd-complete/enterprise-cost');
    expect(resolveEnvironmentConstraints(env, active)).toEqual(profile.spec.constraints);
    expect(resolveEnvironmentConstraints(environment(), active)).toEqual([]);
  });

  it.each(['schema', 'render-time', 'audit-time'])('runs capacity, pipeline-shape and recovery families in %s', phase => {
    const active = loadConstraintRegistry();
    const env = environment();
    env.spec.constraints = [{ profile: 'aiwg:cicd-complete/enterprise-cost' }];
    const entries = resolveEnvironmentConstraints(env, active);
    const manifest = read(path.join(framework, 'manifest.json'));
    expect(entries.map(entry => entry.id)).toEqual(manifest.constraints);
    expect(entries.slice(0, 7).every(entry => entry.id.startsWith('capacity.') && entry.enforcement === 'advisory')).toBe(true);
    expect(entries.slice(7, 15)).toHaveLength(8);
    expect(entries.slice(7, 15).every(entry => entry.enforcement === 'blocking')).toBe(true);
    expect(entries.slice(15).map(entry => entry.id)).toEqual([
      'recovery.main-green-gate', 'recovery.bisect-revert', 'recovery.keep-migrations',
      'recovery.repair-ships-on-red', 'recovery.repair-migrates-with-repair',
      'recovery.backpressure-bound', 'recovery.fix-forward',
    ]);
    expect(entries.slice(15, 20).every(entry => entry.enforcement === 'blocking')).toBe(true);
    expect(entries.slice(20).every(entry => entry.enforcement === 'advisory')).toBe(true);
    // Missing inventory and preview must produce findings from every built-in hook that applies.
    // repair-migrates-with-repair is satisfied when no job ships on red. Backpressure is audit-time only.
    const result = validateConstraints(pipeline(), [env], active, { phase });
    expect(result.valid).toBe(false);
    const dormant = phase === 'audit-time'
      ? ['recovery.repair-migrates-with-repair']
      : ['recovery.repair-migrates-with-repair', 'recovery.backpressure-bound'];
    const expected = manifest.constraints.filter(id => !dormant.includes(id));
    expect([...new Set(result.diagnostics.map(item => item.id))].sort()).toEqual([...expected].sort());
    expect(result.diagnostics.filter(item => item.id.startsWith('capacity.'))
      .every(item => item.enforcement === 'advisory')).toBe(true);
    expect(result.diagnostics.filter(item => !item.id.startsWith('capacity.') && !item.id.startsWith('recovery.'))
      .every(item => item.enforcement === 'blocking')).toBe(true);
    expect(result.diagnostics.some(item => item.id.startsWith('recovery.'))).toBe(true);
  });

  it('keeps enterprise-cost opt-in as installed families populate the foundation', () => {
    const active = loadConstraintRegistry();
    const env = environment();
    env.spec.constraints = [{ profile: 'aiwg:cicd-complete/enterprise-cost' }];
    expect(resolveEnvironmentConstraints(env, active)).toEqual(active.profiles.get('aiwg:cicd-complete/enterprise-cost').spec.constraints);
    expect(resolveEnvironmentConstraints(environment(), active)).toEqual([]);
  });

  it('extends the existing WorkflowExtension declaration and discovers its definition', async () => {
    const validate = new Ajv({ strict: true }).compile(read(path.join(root,
      'agentic/code/addons/aiwg-utils/workflow/schemas/workflow-extension.schema.json')));
    expect(validate(load(readFileSync(path.join(extension, 'ADDON.yaml'), 'utf8')))).toBe(true);
    expect(registry().definitions.has('example.required-input')).toBe(true);
    const options = temporaryRegistry();
    cpSync(extension, path.join(options.root, 'agentic/code/extensions/example-constraints'), { recursive: true });
    expect(await getAllExtensions(options.root)).toContain('example-constraints');
  });

  it('binds the environment schema to installed ids and rejects an unknown constraint id', () => {
    const active = registry();
    const env = bound();
    expect(active.validateEnvironment(env)).toBe(true);
    env.spec.constraints[0].overrides[0].id = 'example.unknown';
    expect(active.validateEnvironment(env)).toBe(false);
    expect(active.validateEnvironment.errors).toEqual(expect.arrayContaining([expect.objectContaining({ keyword: 'enum' })]));
    expect(() => resolveEnvironmentConstraints(env, active)).toThrow('example.unknown');
  });

  it('rejects unknown profiles, ids outside the selected profile and invalid merged params even when off', () => {
    const active = registry();
    const env = bound('off');
    env.spec.constraints[0].profile = 'missing';
    expect(() => resolveEnvironmentConstraints(env, active)).toThrow('unknown profile');
    env.spec.constraints[0].profile = 'aiwg:cicd-complete/enterprise-cost';
    expect(() => resolveEnvironmentConstraints(env, active)).toThrow('not in profile');
    env.spec.constraints[0].profile = 'example:fixture';
    env.spec.constraints[0].overrides[0].params = { label: 10 };
    expect(() => resolveEnvironmentConstraints(env, active)).toThrow('example.required-input');
    env.spec.constraints[0].overrides[0].params = { label: 'override' };
    expect(resolveEnvironmentConstraints(env, active)[0].params).toEqual({ label: 'override' });
  });

  it('rejects duplicate definitions, profile entries, references and overrides', () => {
    const options = temporaryRegistry();
    const definition = path.join(options.extensionRoots[0], 'constraints/example.required-input.json');
    cpSync(definition, path.join(options.extensionRoots[0], 'constraints/duplicate.json'));
    expect(() => loadConstraintRegistry(options)).toThrow('duplicate constraint');
    rmSync(path.join(options.extensionRoots[0], 'constraints/duplicate.json'));
    const profileFile = path.join(options.extensionRoots[0], 'profiles/fixture.json');
    const profile = read(profileFile);
    profile.spec.constraints.push(profile.spec.constraints[0]);
    writeFileSync(profileFile, JSON.stringify(profile));
    expect(() => loadConstraintRegistry(options)).toThrow('duplicate constraint');
    const env = bound();
    env.spec.constraints.push(env.spec.constraints[0]);
    expect(() => resolveEnvironmentConstraints(env, registry())).toThrow('duplicate profile');
    env.spec.constraints.pop();
    env.spec.constraints[0].overrides.push(env.spec.constraints[0].overrides[0]);
    expect(() => resolveEnvironmentConstraints(env, registry())).toThrow('duplicate override');
  });

  it('rejects profile ids and parameter schemas that cannot be checked', () => {
    const options = temporaryRegistry();
    const file = path.join(options.extensionRoots[0], 'profiles/fixture.json');
    const profile = read(file);
    profile.spec.constraints[0].id = 'example.unknown';
    writeFileSync(file, JSON.stringify(profile));
    expect(() => loadConstraintRegistry(options)).toThrow('unknown constraint');
    const definitionFile = path.join(options.extensionRoots[0], 'constraints/example.required-input.json');
    const definition = read(definitionFile);
    definition.spec.params = { inventedKeyword: true };
    writeFileSync(definitionFile, JSON.stringify(definition));
    expect(() => loadConstraintRegistry(options)).toThrow('unknown keyword');
  });
});

describe('ci-render constraint preflight', () => {
  it.each(['off', 'advisory', 'blocking'])('applies %s enforcement before template projection', enforcement => {
    const project = vi.fn(() => 'rendered workflow');
    const warn = vi.fn();
    const input = pipeline();
    const env = bound(enforcement);
    const active = registry();
    if (enforcement === 'blocking') {
      expect(() => renderWithConstraints(input, [env], active, project, { warn }))
        .toThrow(/example.required-input: job 'ci-publish'/);
      expect(project).not.toHaveBeenCalled();
    } else {
      expect(renderWithConstraints(input, [env], active, project, { warn })).toBe('rendered workflow');
      expect(project).toHaveBeenCalledWith(input, [env]);
    }
    expect(warn).toHaveBeenCalledTimes(enforcement === 'advisory' ? 1 : 0);
    if (enforcement === 'advisory') expect(warn).toHaveBeenCalledWith(expect.stringContaining('example.required-input'));
  });

  it('preserves a pipeline without a profile and accepts a satisfied blocking constraint', () => {
    const input = pipeline();
    const before = JSON.stringify(input);
    const project = vi.fn(doc => JSON.stringify(doc));
    const warn = vi.fn();
    expect(renderWithConstraints(input, [environment()], registry(), project, { warn })).toBe(before);
    expect(warn).not.toHaveBeenCalled();
    input.spec.stages[0].jobs[0].inputs.fixture_marker = true;
    expect(validateConstraints(input, [bound()], registry())).toEqual({ valid: true, diagnostics: [] });
  });

  it('fails closed on unresolved environment bindings and overlapping policies', () => {
    expect(() => validateConstraints(pipeline(), [], registry())).toThrow('unresolved CIEnvironment');
    const active = registry();
    active.profiles.set('example:second', active.profiles.get('example:fixture'));
    const env = bound();
    env.spec.constraints.push({ profile: 'example:second' });
    expect(() => validateConstraints(pipeline(), [env], active)).toThrow('duplicate effective constraint');
  });

  it('supports named checker hooks, params, audit and schema phases without executing extension code', () => {
    const active = registry();
    const definition = active.definitions.get('example.required-input');
    definition.check = { phase: 'audit-time', validator: 'example.audit' };
    expect(validateConstraints(pipeline(), [bound()], active).diagnostics).toEqual([]);
    expect(() => validateConstraints(pipeline(), [bound()], active, { phase: 'audit-time' }))
      .toThrow('example.required-input: unresolved validator');
    const audit = vi.fn(() => [{ subject: "pool 'fixture'", message: 'synthetic failure' }]);
    const result = validateConstraints(pipeline(), [bound('advisory')], active,
      { phase: 'audit-time', validators: { 'example.audit': audit } });
    expect(result.valid).toBe(true);
    expect(result.diagnostics[0].message).toContain("example.required-input: pool 'fixture'");
    expect(audit.mock.calls[0][0].params).toEqual({ label: 'fixture' });
    definition.check.phase = 'schema';
    expect(validateConstraints(pipeline(), [bound()], active, { validators: { 'example.audit': audit } }).valid).toBe(false);
    const spoof = () => [{ subject: 'fixture', message: 'failure', enforcement: 'off' }];
    expect(validateConstraints(pipeline(), [bound()], active, { validators: { 'example.audit': spoof } }).valid).toBe(false);
    expect(() => validateConstraints(pipeline(), [bound()], active, { validators: { 'example.audit': () => null } }))
      .toThrow('example.required-input: invalid validator result');
  });

  it('the local validator CLI returns failure for blocking and success with advisory diagnostics', () => {
    const options = temporaryRegistry();
    const envFile = path.join(options.root, 'environment.json');
    for (const enforcement of ['blocking', 'advisory']) {
      writeFileSync(envFile, JSON.stringify(bound(enforcement)));
      const stderr = vi.fn();
      const stdout = vi.fn();
      const exitCode = runConstraintValidation([
        path.join(root, 'test/fixtures/cicd/valid/ci-pipeline-flag.json'), envFile,
        '--extension', extension], { stdout, stderr });
      expect(exitCode).toBe(enforcement === 'blocking' ? 1 : 0);
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("example.required-input: job 'ci-publish'"));
      expect(JSON.parse(stdout.mock.calls[0][0]).valid).toBe(enforcement === 'advisory');
    }
  });
});
