// Semantic job preflight shared by ci-render and ci-drift-check. No provider execution.
import { isDeepStrictEqual as equal } from 'node:util';

const jobs = pipeline => pipeline.spec.stages.flatMap(stage => stage.jobs);
const fail = message => { throw new Error(`job execution: ${message}`); };
const entries = value => Object.entries(value ?? {});
const matches = (leg, row) => entries(row).every(([key, value]) => equal(leg[key], value));
const strings = (value, visit, path = '') => {
  if (typeof value === 'string') visit(value, path);
  else if (value && typeof value === 'object') for (const [key, child] of entries(value)) strings(child, visit, `${path}/${key}`);
};

// Actions include semantics: merge into compatible original legs, otherwise append.
// Bound expansion prevents an accidentally enormous Cartesian product during preflight.
export function matrixLegs(strategy) {
  if (!strategy) return [{}];
  const { dimensions, include = [], exclude = [] } = strategy.matrix;
  let legs = [{}];
  for (const [key, values] of entries(dimensions)) {
    if (legs.length * values.length > 256) fail('matrix exceeds 256 legs');
    legs = legs.flatMap(leg => values.map(value => ({ ...leg, [key]: value })));
  }
  for (const row of exclude) {
    if (Object.keys(row).some(key => !Object.hasOwn(dimensions, key))) fail('exclude references an unknown dimension');
  }
  legs = legs.filter(leg => !exclude.some(row => matches(leg, row)));
  const original = legs.map(leg => ({ ...leg }));
  const added = [];
  for (const row of include) {
    let merged = false;
    original.forEach((leg, index) => {
      if (entries(row).every(([key, value]) => !Object.hasOwn(dimensions, key) || equal(leg[key], value))) {
        Object.assign(legs[index], row);
        merged = true;
      }
    });
    if (!merged) added.push({ ...row });
  }
  legs.push(...added);
  if (!legs.length || legs.length > 256) fail('matrix must produce 1–256 legs');
  return legs;
}

function checkExpressions(job, legs) {
  // Matrix use is limited to job/step display names, env and capability inputs.
  strings(job, (value, path) => {
    if (value.includes('${{') && (/^\/strategy\//.test(path)
      || /^\/(id|capability|depends_on|runner_pool|runner_labels|environment)(\/|$)/.test(path)
      || /^\/steps\/\d+\/(id|capability)$/.test(path))) fail(`${job.id}${path}: expressions require a dynamic value scope`);
    const expressions = [...value.matchAll(/\$\{\{([\s\S]*?)\}\}/g)];
    for (const expression of expressions) {
      const tokens = expression[1].replace(/'(?:[^']|'')*'|"(?:\\.|[^"\\])*"/g, '');
      if (!/\bmatrix\b/.test(tokens)) continue;
      if (!/^\/(name|env(?:\/|$)|inputs(?:\/|$)|steps\/\d+\/(name|env(?:\/|$)|inputs(?:\/|$)))/.test(path)) {
        fail(`${job.id}${path}: matrix is outside expression scope`);
      }
      const key = /^\s*matrix\.([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(expression[1])?.[1];
      if (!key || !job.strategy || legs.some(leg => !Object.hasOwn(leg, key))) {
        fail(`${job.id}${path}: invalid matrix reference '${expression[1].trim()}'`);
      }
    }
    if (/\$\{\{\s*matrix\b/.test(value.replace(/\$\{\{[\s\S]*?\}\}/g, ''))) fail(`${job.id}${path}: malformed matrix expression`);
  });
}

export function nativeStrategy(strategy) {
  if (!strategy) return undefined;
  const { dimensions, include, exclude } = strategy.matrix;
  return { ...(strategy.fail_fast === undefined ? {} : { 'fail-fast': strategy.fail_fast }),
    matrix: { ...dimensions, ...(include === undefined ? {} : { include }), ...(exclude === undefined ? {} : { exclude }) } };
}

function registrationFor(job, environment, bindings) {
  const runner = environment.spec.runner;
  const pool = runner.pools?.filter(item => item.name === (job.runner_pool ?? runner.default_pool));
  if ((job.runner_pool ?? runner.default_pool) && pool?.length !== 1) fail(`${job.id}: unresolved runner pool`);
  const labels = job.runner_labels ?? pool?.[0]?.labels ?? runner.labels;
  const registrations = (bindings.registrations ?? []).filter(item => item.environment === environment.metadata.name
    && equal(item.labels, labels));
  if (registrations.length !== 1) fail(`${job.id}: missing or ambiguous runner registration for ${labels.join(',')}`);
  const registration = registrations[0];
  if (!['untrusted', 'trusted'].includes(registration.trust) || typeof registration.evidence !== 'string' || !registration.evidence
    || !['container', 'host', 'hosted'].includes(registration.execution?.mode)
    || typeof registration.execution?.runtime !== 'string' || !registration.execution.runtime) {
    fail(`${job.id}: registration requires trust, evidence and execution mode/runtime`);
  }
  if (registration.execution.mode === 'container' && !/^.+@sha256:[a-f0-9]{64}$/.test(registration.execution.image ?? '')) {
    fail(`${job.id}: registration container requires a digest-pinned image`);
  }
  if (bindings.provider === 'gitea-actions' && registration.execution.mode === 'hosted') fail(`${job.id}: Gitea requires an act_runner registration`);
  return { labels, registration };
}

// Return receipt material, distinguishing reviewed local inventory from live registration.
export function resolveJobExecution(pipeline, environments, bindings = {}) {
  strings(pipeline, (value, path) => {
    if (/\$\{\{[^}]*\bmatrix\b/.test(value) && !/^\/spec\/stages\/\d+\/jobs\/\d+\//.test(path)) fail(`${path}: matrix is outside job scope`);
  });
  const byName = new Map();
  for (const environment of environments) {
    if (byName.has(environment.metadata.name)) fail(`ambiguous CIEnvironment '${environment.metadata.name}'`);
    byName.set(environment.metadata.name, environment);
  }
  const seen = new Set();
  const receipt = [];
  for (const job of jobs(pipeline)) {
    if (seen.has(job.id)) fail(`duplicate job '${job.id}'`);
    seen.add(job.id);
    const name = job.environment?.name ?? (pipeline.spec.environments.length === 1 ? pipeline.spec.environments[0] : undefined);
    if (!name) fail(`${job.id}: unbound or ambiguous environment selection`);
    if (!pipeline.spec.environments.includes(name) || !byName.has(name)) fail(`${job.id}: unresolved CIEnvironment '${name}'`);
    const legs = matrixLegs(job.strategy);
    checkExpressions(job, legs);
    for (const invocation of [job, ...(job.steps ?? [])]) {
      if (entries(invocation.env).some(([key]) => /^CI_(CAPABILITY|INPUTS|ENVIRONMENT|BINDINGS|RETRY)$/.test(key))) fail(`${job.id}: reserved adapter env key`);
    }
    const ids = new Set();
    for (const step of job.steps ?? []) {
      if (ids.has(step.id)) fail(`${job.id}: duplicate step '${step.id}'`);
      ids.add(step.id);
    }
    const needsInventory = job.steps || job.strategy || job.environment || bindings.provider;
    let resolution;
    if (needsInventory) {
      if (!['gitea-actions', 'github-actions'].includes(bindings.provider)
        || !pipeline.spec.render.targets.includes(bindings.provider)) fail(`${job.id}: reviewed provider binding required`);
      if (typeof bindings.capability_command !== 'string' || !bindings.capability_command.trim()) fail(`${job.id}: reviewed capability_command required`);
      resolution = registrationFor(job, byName.get(name), bindings);
    }
    receipt.push({ job: job.id, environment: name, workspace: 'shared-per-leg', legs,
      steps: (job.steps ?? []).map(step => ({ source: step.id, provider: step.id })),
      ...(resolution ? { labels: resolution.labels, trust: resolution.registration.trust,
        execution: resolution.registration.execution, bindingsPath: bindings.bindings_path ?? 'ci/bindings.json', capabilityCommand: bindings.capability_command, inventoryEvidence: resolution.registration.evidence,
        registration: 'reviewed-local-inventory', liveRegistration: 'unverified' } : { registration: 'unverified' }) });
  }
  return receipt;
}

// Compare source invocations to an inert recipe projection; helpers remain separate jobs.
export function checkJobExecutionDrift(pipeline, workflows, receipt) {
  for (const workflow of workflows) for (const job of jobs(pipeline)) {
    if (!job.steps && !job.strategy && !job.environment) continue;
    const rendered = workflow?.jobs?.[job.id];
    const resolved = receipt.find(item => item.job === job.id);
    if (!rendered) fail(`${job.id}: missing provider job`);
    if (!equal(rendered.strategy, nativeStrategy(job.strategy))) fail(`${job.id}: matrix strategy drift`);
    if (!equal(rendered.name, job.name) || !equal(rendered.env, job.env)) fail(`${job.id}: name/env drift`);
    if (!equal(rendered['runs-on'], resolved.labels)) fail(`${job.id}: runner label drift`);
    if (resolved.execution?.mode === 'container' && rendered.container !== resolved.execution.image) fail(`${job.id}: execution runtime drift`);
    const sourceIds = (job.steps ?? []).map(step => step.id);
    if ((job.depends_on ?? []).some(id => !(rendered.needs ?? []).includes(id))) fail(`${job.id}: dependency drift`);
    if (job.steps && rendered.steps?.length !== job.steps.length) fail(`${job.id}: unmapped provider steps`);
    const projected = (rendered.steps ?? []).filter(step => sourceIds.includes(step.id));
    if (!equal(projected.map(step => step.id), sourceIds)) fail(`${job.id}: step order/map drift`);
    if (!job.steps) {
      const invocations = (rendered.steps ?? []).filter(step => step.env?.CI_CAPABILITY === job.capability);
      if (invocations.length !== 1) fail(`${job.id}: missing or ambiguous capability invocation`);
      projected.push(invocations[0]);
    }
    for (const [index, step] of (job.steps ?? [job]).entries()) {
      const output = projected[index];
      let inputs;
      try { inputs = JSON.parse(output.env?.CI_INPUTS ?? '{}'); } catch { fail(`${job.id}/${step.id}: invalid CI_INPUTS`); }
      if (output.env?.CI_CAPABILITY !== step.capability || !equal(inputs, step.inputs ?? {})
        || output.env?.CI_ENVIRONMENT !== resolved.environment || output.env?.CI_BINDINGS !== resolved.bindingsPath
        || (job.steps && !equal(output.name, step.name))
        || entries(job.steps ? step.env : {}).some(([key, value]) => output.env?.[key] !== value)) fail(`${job.id}/${step.id}: invocation drift`);
      const allowedEnv = new Set([...Object.keys(step.env ?? {}), 'CI_CAPABILITY', 'CI_INPUTS', 'CI_ENVIRONMENT', 'CI_BINDINGS', 'CI_RETRY']);
      if (Object.keys(output.env ?? {}).some(key => !allowedEnv.has(key))) fail(`${job.id}/${step.id}: extra invocation env`);
      let retry;
      try { retry = output.env?.CI_RETRY === undefined ? undefined : JSON.parse(output.env.CI_RETRY); } catch { fail(`${job.id}/${step.id}: invalid retry binding`); }
      if (job.retry ? !equal(retry, job.retry) : retry !== undefined && !equal(retry, { max_attempts: 1 })) fail(`${job.id}/${step.id}: retry drift`);
      if (output.run !== resolved.capabilityCommand) fail(`${job.id}/${step.id}: missing adapter invocation`);
    }
  }
}
