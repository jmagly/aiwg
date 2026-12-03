// Resolve opt-in constraint contracts and guard CI template projection without executing provider work.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Ajv from 'ajv';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { resolveJobExecution, checkJobExecutionDrift, checkGateExecutionDrift, checkDirectExecutionDrift, hasExecutionControls } from './job-execution.mjs';
import { recoveryValidators } from './recovery.mjs';
import { load } from 'js-yaml';
import { capacityValidators } from './capacity.mjs';
import { pipelineShapeValidators } from './pipeline-shape.mjs';

const frameworkRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = file => file.endsWith('.json')
  ? JSON.parse(readFileSync(file, 'utf8')) : load(readFileSync(file, 'utf8'));
const files = directory => existsSync(directory) ? readdirSync(directory).sort()
  .filter(name => /\.(json|ya?ml)$/.test(name)).map(name => join(directory, name)) : [];
const compile = schema => new Ajv({ strict: true, allErrors: true }).compile(schema);
function assertValid(validate, document, label) {
  if (!validate(document)) throw new Error(`${label}: ${JSON.stringify(validate.errors)}`);
}
function unique(map, key, value, label) {
  if (map.has(key)) throw new Error(`duplicate ${label} '${key}'`);
  map.set(key, value);
}

export function loadConstraintRegistry({ root = frameworkRoot, extensionRoots = [], profileFiles = [] } = {}) {
  const schema = name => read(join(root, 'schemas', `${name}.schema.json`));
  const validateDefinition = compile(schema('constraint-definition'));
  const validateProfile = compile(schema('constraint-profile'));
  const definitions = new Map();
  const profiles = new Map();
  const roots = [root];
  for (const extension of extensionRoots) {
    const manifest = read(join(extension, 'ADDON.yaml'));
    if (manifest.spec.extends !== 'cicd-complete') throw new Error(`${extension}: requires cicd-complete`);
    roots.push(extension);
  }
  for (const directory of roots) {
    const manifest = directory === root ? null : read(join(directory, 'ADDON.yaml'));
    if (manifest && manifest.spec.constraints !== 'auto-discover') continue;
    for (const file of files(join(directory, 'constraints'))) {
      const definition = read(file);
      assertValid(validateDefinition, definition, file);
      const params = compile(definition.spec.params);
      const check = definition.spec.check;
      const assertion = check.validator === 'json-schema' ? compile(check.assertion) : null;
      unique(definitions, definition.metadata.name, { ...definition.spec, params, assertion }, 'constraint');
    }
  }
  for (const directory of roots) {
    const manifest = directory === root ? null : read(join(directory, 'ADDON.yaml'));
    if (manifest && manifest.spec.profiles !== 'auto-discover') continue;
    profileFiles = [...profileFiles, ...files(join(directory, 'profiles'))];
  }
  for (const file of profileFiles) {
    const profile = read(file);
    assertValid(validateProfile, profile, file);
    const seen = new Set();
    for (const constraint of profile.spec.constraints) {
      if (seen.has(constraint.id)) throw new Error(`${file}: duplicate constraint '${constraint.id}'`);
      seen.add(constraint.id);
      const definition = definitions.get(constraint.id);
      if (!definition) throw new Error(`${file}: unknown constraint '${constraint.id}'`);
      assertValid(definition.params, constraint.params ?? {}, constraint.id);
    }
    unique(profiles, profile.metadata.name, profile, 'profile');
  }
  const environmentSchema = schema('ci-environment');
  // The standalone schema is closed. Binding opens only ids actually installed.
  environmentSchema.definitions.knownConstraintId = definitions.size
    ? { enum: [...definitions.keys()] } : { not: {} };
  return { definitions, profiles, environmentSchema, validateEnvironment: compile(environmentSchema),
    validatePipeline: compile(schema('ci-pipeline')), validateBindings: compile(schema('ci-runtime-bindings')) };
}

export function resolveEnvironmentConstraints(environment, registry) {
  for (const reference of environment?.spec?.constraints ?? []) {
    for (const override of reference.overrides ?? []) {
      if (!registry.definitions.has(override.id)) throw new Error(`unknown constraint '${override.id}'`);
    }
  }
  assertValid(registry.validateEnvironment, environment, 'CIEnvironment');
  const resolved = new Map();
  const references = new Set();
  for (const reference of environment.spec.constraints ?? []) {
    if (references.has(reference.profile)) throw new Error(`duplicate profile '${reference.profile}'`);
    references.add(reference.profile);
    const profile = registry.profiles.get(reference.profile);
    if (!profile) throw new Error(`unknown profile '${reference.profile}'`);
    const overrides = new Map();
    for (const override of reference.overrides ?? []) {
      unique(overrides, override.id, override, 'override');
      if (!profile.spec.constraints.some(item => item.id === override.id)) {
        throw new Error(`constraint '${override.id}' is not in profile '${reference.profile}'`);
      }
    }
    for (const entry of profile.spec.constraints) {
      const override = overrides.get(entry.id) ?? {};
      const effective = { ...entry, ...override, params: { ...entry.params, ...override.params } };
      assertValid(registry.definitions.get(entry.id).params, effective.params, entry.id);
      // Ambiguous overlapping profiles must be resolved by the operator, never silently weakened.
      unique(resolved, entry.id, effective, 'effective constraint');
    }
  }
  return [...resolved.values()];
}

export function validateConstraints(pipeline, environments, registry, { phase = 'render-time', validators = {}, workflows = [], shapeBindings = {}, executionBindings = {} } = {}) {
  if (!['schema', 'render-time', 'audit-time'].includes(phase)) throw new Error(`unknown phase '${phase}'`);
  assertValid(registry.validatePipeline, pipeline, 'CIPipeline');
  if (executionBindings.apiVersion !== undefined || executionBindings.kind !== undefined || executionBindings.render_contract !== undefined) {
    assertValid(registry.validateBindings, executionBindings, 'CIRuntimeBindings');
  }
  const execution = resolveJobExecution(pipeline, environments, executionBindings);
  if (phase === 'audit-time' && !workflows.length && (hasExecutionControls(pipeline, environments) || executionBindings.gates)) {
    throw new Error('job execution: audit requires a workflow preview');
  }
  checkJobExecutionDrift(pipeline, workflows, execution);
  checkGateExecutionDrift(pipeline, workflows, execution, executionBindings);
  checkDirectExecutionDrift(pipeline, environments, executionBindings, workflows);
  const availableValidators = { ...capacityValidators, ...pipelineShapeValidators({ workflows, shapeBindings }), ...recoveryValidators, ...validators };
  const diagnostics = [];
  const byName = new Map();
  for (const environment of environments) unique(byName, environment.metadata.name, environment, 'environment');
  for (const name of pipeline.spec.environments) {
    const environment = byName.get(name);
    if (!environment) throw new Error(`unresolved CIEnvironment '${name}'`);
    for (const constraint of resolveEnvironmentConstraints(environment, registry)) {
      if (constraint.enforcement === 'off') continue;
      const definition = registry.definitions.get(constraint.id);
      const check = definition.check;
      if (check.phase !== 'schema' && check.phase !== phase) continue;
      let violations;
      if (check.validator === 'json-schema') {
        const subjects = check.target === 'job'
          ? pipeline.spec.stages.flatMap(stage => stage.jobs.map(job => ({ subject: `job '${job.id}'`, value: job })))
          : [{ subject: check.target === 'pipeline' ? `pipeline '${pipeline.metadata.name}'` : `environment '${name}'`,
            value: check.target === 'pipeline' ? pipeline : environment }];
        violations = subjects.filter(item => !definition.assertion(item.value)).map(item => ({
          subject: item.subject, message: 'fails JSON Schema assertion',
        }));
      } else {
        const validator = Object.hasOwn(availableValidators, check.validator) ? availableValidators[check.validator] : undefined;
        if (!validator) throw new Error(`${constraint.id}: unresolved validator '${check.validator}'`);
        const scoped = { ...pipeline, spec: { ...pipeline.spec, stages: pipeline.spec.stages.map(stage => ({
          ...stage, jobs: stage.jobs.filter(job => execution.find(item => item.job === job.id)?.environment === name),
        })) } };
        violations = validator({ pipeline: scoped, environment, params: constraint.params, phase });
        if (!Array.isArray(violations) || violations.some(item => typeof item?.subject !== 'string' || !item.subject || typeof item?.message !== 'string' || !item.message)) {
          throw new Error(`${constraint.id}: invalid validator result`);
        }
      }
      for (const violation of violations) diagnostics.push({
        id: constraint.id, enforcement: constraint.enforcement, environment: name,
        subject: violation.subject, message: `${constraint.id}: ${violation.subject}: ${violation.message}`,
      });
    }
  }
  return { valid: !diagnostics.some(item => item.enforcement === 'blocking'), diagnostics };
}

export function renderWithConstraints(pipeline, environments, registry, project, options = {}) {
  const result = validateConstraints(pipeline, environments, registry, { ...options, phase: 'render-time' });
  const warn = options.warn ?? console.warn;
  for (const diagnostic of result.diagnostics.filter(item => item.enforcement === 'advisory')) warn(diagnostic.message);
  if (!result.valid) throw new Error(result.diagnostics.filter(item => item.enforcement === 'blocking')
    .map(item => item.message).join('\n'));
  const output = project(pipeline, environments);
  if (hasExecutionControls(pipeline, environments) || options.executionBindings?.gates) {
    const previews = Array.isArray(output) ? output : [output];
    if (!previews.length) throw new Error('job execution: projection requires a workflow preview');
    checkJobExecutionDrift(pipeline, previews.map(preview => typeof preview === 'string' ? load(preview) : preview),
      resolveJobExecution(pipeline, environments, options.executionBindings));
    checkGateExecutionDrift(pipeline, previews.map(preview => typeof preview === 'string' ? load(preview) : preview),
      resolveJobExecution(pipeline, environments, options.executionBindings), options.executionBindings);
    checkDirectExecutionDrift(pipeline, environments, options.executionBindings ?? {},
      previews.map(preview => typeof preview === 'string' ? load(preview) : preview));
  }
  return output;
}

// Run the reviewed projection twice with isolated inputs. Callers can use a fresh
// process per callback; checking each result against the source detects stable
// misrendering as well as byte instability. This never installs or executes CI.
export function renderRepeatably(pipeline, environments, registry, project, options = {}) {
  const { template, pins, executionBindings } = options;
  if (typeof template !== 'string' || !template || typeof pins !== 'string' || !pins
    || executionBindings?.render_contract !== 'ordered-actions/v1') {
    throw new Error('render repeatability: reviewed template, pins and versioned direct binding required');
  }
  const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const inputs = { pipeline, environments, bindings: executionBindings };
  const baseline = structuredClone(inputs);
  const outputs = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const copy = structuredClone(baseline);
    const output = renderWithConstraints(copy.pipeline, copy.environments, registry,
      (source, envs) => project(source, envs, copy.bindings), { ...options, executionBindings: copy.bindings });
    if (!isDeepStrictEqual(copy, baseline)) throw new Error('render repeatability: renderer mutated reviewed inputs');
    if (typeof output !== 'string') throw new Error('render repeatability: one UTF-8 workflow required');
    const audit = validateConstraints(copy.pipeline, copy.environments, registry, { ...options,
      executionBindings: copy.bindings, phase: 'audit-time', workflows: [load(output)] });
    if (!audit.valid) throw new Error('render repeatability: semantic audit blocked');
    const actions = new Set(pins.split('\n').filter(line => line.startsWith('action '))
      .map(line => { const [, action, sha] = line.split(/\s+/); return `${action}@${sha}`; }));
    const workflow = load(output);
    for (const job of Object.values(workflow.jobs)) for (const step of job.steps ?? []) {
      if (step.uses && (!/@[a-f0-9]{40}$/.test(step.uses) || !actions.has(step.uses))) {
        throw new Error('render repeatability: action absent from reviewed pin manifest');
      }
    }
    outputs.push(output);
  }
  if (outputs[0] !== outputs[1]) throw new Error('render repeatability: output bytes differ');
  if (!isDeepStrictEqual(load(outputs[0]), load(outputs[1]))) throw new Error('render repeatability: semantics differ');
  return { output: outputs[0], receipt: { apiVersion: 'cicd.aiwg.io/v1', kind: 'CIRenderReceipt',
    contract: executionBindings.render_contract, provider: executionBindings.provider,
    input_digest: digest(JSON.stringify({ pipeline, environments })), binding_plan_digest: digest(JSON.stringify(executionBindings)),
    template_digest: digest(template), pin_digest: digest(pins), output_digest: digest(outputs[0]),
    semantic_digest: digest(JSON.stringify(load(outputs[0]))), renders: 2, semantic_audit: 'PASS',
    execution: resolveJobExecution(pipeline, environments, executionBindings),
    provider_acceptance: 'unverified', installation: 'HOLD until runtime and provider validation' } };
}

// Local validation only: no provider calls, plugins executed, or workflow writes.
export function runConstraintValidation(argv, { stdout = console.log, stderr = console.error } = {}) {
  try {
    const args = [...argv];
    const extensionRoots = [];
    const profileFiles = [];
    const workflows = [];
    let shapeBindings = {};
    let executionBindings = {};
    let phase = 'render-time';
    const inputs = [];
    while (args.length) {
      const arg = args.shift();
      if (['--extension', '--profile', '--phase', '--workflow', '--shape-bindings', '--execution-bindings'].includes(arg)) {
        const value = args.shift();
        if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
        if (arg === '--extension') extensionRoots.push(resolve(value));
        else if (arg === '--profile') profileFiles.push(resolve(value));
        else if (arg === '--workflow') workflows.push(read(resolve(value)));
        else if (arg === '--execution-bindings') executionBindings = read(resolve(value));
        else if (arg === '--shape-bindings') shapeBindings = read(resolve(value));
        else phase = value;
      } else if (arg.startsWith('--')) throw new Error(`unknown option '${arg}'`);
      else inputs.push(arg);
    }
    if (!inputs.length) throw new Error('usage: constraints.mjs PIPELINE ENVIRONMENT... [--extension DIR] [--profile FILE] [--phase render-time|audit-time|schema] [--workflow FILE] [--shape-bindings FILE] [--execution-bindings FILE]');
    const [pipeline, ...environments] = inputs.map(read);
    const registry = loadConstraintRegistry({ extensionRoots, profileFiles });
    const result = validateConstraints(pipeline, environments, registry, { phase, workflows, shapeBindings, executionBindings });
    for (const item of result.diagnostics) stderr(`${item.enforcement}: ${item.message}`);
    stdout(JSON.stringify(result));
    return result.valid ? 0 : 1;
  } catch (error) {
    stderr(error.message);
    return 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runConstraintValidation(process.argv.slice(2));
}
