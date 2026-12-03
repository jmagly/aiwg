// Semantic job preflight shared by ci-render and ci-drift-check. No provider execution.
import { isDeepStrictEqual as equal } from 'node:util';

const jobs = pipeline => pipeline.spec.stages.flatMap(stage => stage.jobs);
const fail = message => { throw new Error(`job execution: ${message}`); };
const entries = value => Object.entries(value ?? {});
const matches = (leg, row) => entries(row).every(([key, value]) => equal(leg[key], value));
const concurrency = value => value === undefined ? undefined : { group: value.group, 'cancel-in-progress': value.cancel_in_progress };
export const hasExecutionControls = (pipeline, environments = []) => Boolean(pipeline.spec.env || pipeline.spec.concurrency
  || jobs(pipeline).some(job => job.steps || job.strategy || job.environment || job.if || job.concurrency)
  || environments.some(environment => pipeline.spec.environments.includes(environment.metadata.name) && environment.spec.execution));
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
  const policy = environment.spec.execution;
  if (policy) {
    for (const [key, value] of entries(policy)) {
      if (!equal(registration.execution[key], value)) fail(`/environments/${environment.metadata.name}/spec/execution/${key}: inventory mismatch for ${job.id}`);
    }
    if (policy.mode !== 'container' && registration.trust !== 'trusted') fail(`/environments/${environment.metadata.name}/spec/execution: attested host requires trusted inventory`);
  }
  return { labels, registration };
}

// Return receipt material, distinguishing reviewed local inventory from live registration.
export function resolveJobExecution(pipeline, environments, bindings = {}) {
  for (const [scope, value] of [['/spec/env', pipeline.spec.env], ['/spec/concurrency', pipeline.spec.concurrency],
    ...jobs(pipeline).map(job => [`/jobs/${job.id}`, { if: job.if, concurrency: job.concurrency,
      steps: job.steps?.map(step => ({ if: step.if })) }])]) {
    strings(value, (expression, path) => {
      const foreign = bindings.provider === 'github-actions' ? 'gitea' : null;
      if (foreign && new RegExp(`\\$\\{\\{[^}]*\\b${foreign}\\.`).test(expression)) fail(`${scope}${path}: unsupported ${foreign} context for ${bindings.provider}; review a native binding`);
    });
  }
  strings(pipeline, (value, path) => {
    if (/\$\{\{[^}]*\bmatrix\b/.test(value) && !/^\/spec\/stages\/\d+\/jobs\/\d+\//.test(path)) fail(`${path}: matrix is outside job scope`);
  });
  const byName = new Map();
  for (const environment of environments) {
    if (byName.has(environment.metadata.name)) fail(`ambiguous CIEnvironment '${environment.metadata.name}'`);
    strings(environment.spec.execution, (value, path) => {
      if (value.includes('${{')) fail(`/environments/${environment.metadata.name}/spec/execution${path}: execution policy must be static`);
    });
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
    for (const invocation of [pipeline.spec, job, ...(job.steps ?? [])]) {
      if (entries(invocation.env).some(([key]) => /^CI_(CAPABILITY|INPUTS|ENVIRONMENT|BINDINGS|BINDING|RETRY)$/.test(key))) fail(`${job.id}: reserved adapter env key`);
    }
    const ids = new Set();
    for (const step of job.steps ?? []) {
      if (ids.has(step.id)) fail(`${job.id}: duplicate step '${step.id}'`);
      ids.add(step.id);
      if (step.capability === 'ci-verify-source' && step.inputs?.scope === 'push-range') {
        const checkout = job.steps.slice(0, job.steps.indexOf(step)).findLast(item => item.capability === 'ci-checkout');
        if (checkout?.inputs?.fetch_depth !== 0 || checkout.inputs.workspace !== step.inputs.workspace) {
          fail(`/jobs/${job.id}/steps/${step.id}/inputs/scope: push-range requires preceding full-history checkout in the same workspace`);
        }
      }
      if (bindings.capabilities) {
        const binding = bindings.capabilities[`${job.id}/${step.id}`];
        if (!binding || binding.capability !== step.capability || !equal(binding.inputs, step.inputs ?? {})) {
          fail(`/jobs/${job.id}/steps/${step.id}/inputs: reviewed capability binding mismatch`);
        }
      }
    }
    const needsInventory = job.steps || job.strategy || job.environment || job.if || job.concurrency || pipeline.spec.concurrency || pipeline.spec.env || byName.get(name).spec.execution || bindings.gates || bindings.provider;
    let resolution;
    if (needsInventory) {
      if (!['gitea-actions', 'github-actions'].includes(bindings.provider)
        || !pipeline.spec.render.targets.includes(bindings.provider)) fail(`${job.id}: reviewed provider binding required`);
      if (typeof bindings.capability_command !== 'string' || !bindings.capability_command.trim()) fail(`${job.id}: reviewed capability_command required`);
      resolution = registrationFor(job, byName.get(name), bindings);
    }
    receipt.push({ job: job.id, environment: name, workspace: 'shared-per-leg', legs,
      ...(byName.get(name).spec.execution ? { executionPolicy: byName.get(name).spec.execution } : {}),
      steps: (job.steps ?? []).map(step => ({ source: step.id, provider: step.id })),
      ...(resolution ? { labels: resolution.labels, trust: resolution.registration.trust,
        execution: resolution.registration.execution, bindingsPath: bindings.bindings_path ?? 'ci/bindings.json', capabilityCommand: bindings.capability_command, inventoryEvidence: resolution.registration.evidence,
        registration: 'reviewed-local-inventory', liveRegistration: 'unverified' } : { registration: 'unverified' }) });
  }
  return receipt;
}

// Compare source invocations to an inert recipe projection; helpers remain separate jobs.
export function checkJobExecutionDrift(pipeline, workflows, receipt) {
  for (const workflow of workflows) {
    for (const [key, value] of [['env', pipeline.spec.env], ['concurrency', concurrency(pipeline.spec.concurrency)]]) {
      if (value !== undefined && !equal(workflow?.[key], value)) fail(`/spec/${key}: workflow drift`);
    }
  }
  for (const workflow of workflows) for (const job of jobs(pipeline)) {
    const resolved = receipt.find(item => item.job === job.id);
    if (!job.steps && !job.strategy && !job.environment && !job.if && !job.concurrency
      && !pipeline.spec.env && !pipeline.spec.concurrency && !resolved.executionPolicy) continue;
    const rendered = workflow?.jobs?.[job.id];
    if (!rendered) fail(`${job.id}: missing provider job`);
    if (rendered['continue-on-error'] !== undefined) fail(`/jobs/${job.id}: failure suppression`);
    for (const [key, value] of [['if', job.if], ['timeout-minutes', job.timeout_minutes], ['concurrency', concurrency(job.concurrency)]]) {
      if (!equal(rendered[key], value)) fail(`/jobs/${job.id}/${key}: control drift`);
    }
    if (!equal(rendered.strategy, nativeStrategy(job.strategy))) fail(`${job.id}: matrix strategy drift`);
    if (!equal(rendered.name, job.name) || !equal(rendered.env, job.env)) fail(`${job.id}: name/env drift`);
    if (!equal(rendered['runs-on'], resolved.labels)) fail(`${job.id}: runner label drift`);
    if (!equal(rendered.container, resolved.execution?.mode === 'container' ? resolved.execution.image : undefined)) fail(`${job.id}: execution runtime drift`);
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
      if (job.steps && (!equal(output.if, step.if) || !equal(output['timeout-minutes'], step.timeout_minutes))) fail(`/jobs/${job.id}/steps/${step.id}: condition/timeout drift`);
      if (output['continue-on-error'] !== undefined) fail(`/jobs/${job.id}/steps/${step.id}: failure suppression`);
      let inputs;
      try { inputs = JSON.parse(output.env?.CI_INPUTS ?? '{}'); } catch { fail(`${job.id}/${step.id}: invalid CI_INPUTS`); }
      if (output.env?.CI_CAPABILITY !== step.capability || !equal(inputs, step.inputs ?? {})
        || output.env?.CI_ENVIRONMENT !== resolved.environment || output.env?.CI_BINDINGS !== resolved.bindingsPath
        || (job.steps && !equal(output.name, step.name))
        || entries(job.steps ? step.env : {}).some(([key, value]) => output.env?.[key] !== value)) fail(`${job.id}/${step.id}: invocation drift`);
      const allowedEnv = new Set([...Object.keys(step.env ?? {}), 'CI_CAPABILITY', 'CI_INPUTS', 'CI_ENVIRONMENT', 'CI_BINDINGS', 'CI_BINDING', 'CI_RETRY']);
      if (Object.keys(output.env ?? {}).some(key => !allowedEnv.has(key))) fail(`${job.id}/${step.id}: extra invocation env`);
      let retry;
      try { retry = output.env?.CI_RETRY === undefined ? undefined : JSON.parse(output.env.CI_RETRY); } catch { fail(`${job.id}/${step.id}: invalid retry binding`); }
      if (job.retry ? !equal(retry, job.retry) : retry !== undefined && !equal(retry, { max_attempts: 1 })) fail(`${job.id}/${step.id}: retry drift`);
      if (output.run !== resolved.capabilityCommand) fail(`${job.id}/${step.id}: missing adapter invocation`);
    }
  }
}

// Opt-in report selectors use the existing separate gate jobs and project gate adapter.
export function checkGateExecutionDrift(pipeline, workflows, receipt, bindings = {}) {
  if (!bindings.gates) return;
  if (typeof bindings.gate_command !== 'string' || !bindings.gate_command.trim()) fail('/spec/gates: reviewed gate_command required');
  const gates = entries(bindings.gates);
  const observations = new Map([...(bindings.gate_observations?.trace ? [['trace', bindings.gate_observations.trace]] : []),
    ...(bindings.gate_observations?.coverage ?? []).map(item => [`coverage:${item.slice}`, item])]);
  const remaining = [...(pipeline.spec.gates ?? [])];
  for (const [, item] of gates) {
    const index = remaining.findIndex(gate => equal(gate, item?.gate));
    if (index < 0) fail('/spec/gates: unbound gate definition');
    remaining.splice(index, 1);
  }
  if (remaining.length || !equal(gates.map(([, item]) => item?.selector).sort(), [...observations.keys()].sort())) fail('/spec/gates: incomplete gate bindings');
  const sources = new Map(jobs(pipeline).flatMap(job => (job.steps ?? [job])
    .map(step => [`${job.id}/${step.id}`, step])));
  for (const [selector, observation] of observations) {
    const source = sources.get(observation?.source);
    if (selector === 'trace') {
      if (source?.capability !== 'ci-evidence-trace' || observation.field !== 'gate_value'
        || observation.pack !== 'aiwg:cicd-complete/evidence-verdict') fail('/spec/gates: invalid trace gate scalar');
    } else if (source?.capability !== 'ci-coverage' || observation.field !== 'coverage_percent'
      || observation.pack !== 'aiwg:cicd-complete/coverage-floor'
      || ['suite', 'slice', 'metric', 'test_report', 'coverage_report'].some(key => !equal(observation[key], source.inputs?.[key]))) {
      fail(`/spec/gates: invalid coverage gate selector ${selector}`);
    }
  }
  for (const workflow of workflows) for (const [id, binding] of gates) {
    const output = workflow?.jobs?.[id];
    const execution = receipt.find(item => item.environment === binding.environment);
    const stage = pipeline.spec.stages.find(item => item.id === binding.gate.after);
    if (!output || !execution?.execution || !stage) fail(`/jobs/${id}: unresolved gate job/environment/stage`);
    if (!equal(binding.needs, stage.jobs.map(job => job.id)) || !equal(output.needs, binding.needs)
      || output.if !== binding.if_condition || binding.if_condition !== '${{ always() }}'
      || !Number.isInteger(binding.timeout_minutes) || binding.timeout_minutes < 1
      || output['timeout-minutes'] !== binding.timeout_minutes) fail(`/jobs/${id}: gate dependency/condition/timeout drift`);
    if (!equal(output['runs-on'], execution.labels)
      || !equal(output.container, execution.execution.mode === 'container' ? execution.execution.image : undefined)) fail(`/jobs/${id}: gate execution drift`);
    if (output.env !== undefined || output.strategy !== undefined || output['continue-on-error'] !== undefined
      || output.steps?.length !== 2 || !equal(output.steps[0], binding.checkout)
      || output.steps[1].id !== 'evaluate' || output.steps[1].run !== bindings.gate_command
      || output.steps.some(step => step['continue-on-error'] !== undefined)) fail(`/jobs/${id}: gate invocation drift`);
    let gate;
    try { gate = JSON.parse(output.steps[1].env?.CI_GATE); } catch { fail(`/jobs/${id}: invalid gate JSON`); }
    const { CI_GATE, ...env } = output.steps[1].env ?? {};
    if (!equal(gate, binding.gate) || !equal(env, { CI_GATE_BINDING: binding.selector,
      CI_ENVIRONMENT: binding.environment, CI_BINDINGS: bindings.bindings_path ?? 'ci/bindings.json' })) fail(`/jobs/${id}: gate input/selector drift`);
  }
}

// Normative direct lowering of the existing ordered job recipe. Rollout/protection
// and filtered manual/scheduled events remain blocked, never silently weakened.
export function directExecutionPlan(pipeline, environments, bindings) {
  if (bindings.render_contract !== 'ordered-actions/v1') fail('direct lowering requires ordered-actions/v1');
  if (pipeline.spec.gates?.length && !bindings.gates) fail('/spec/gates: missing reviewed gate bindings');
  if (bindings.capabilities) {
    const sources = jobs(pipeline).flatMap(job => (job.steps ?? []).map(step => `${job.id}/${step.id}`));
    if (!equal(sources.sort(), Object.keys(bindings.capabilities).sort())) fail('/capabilities: incomplete or extra source bindings');
  }
  const on = {};
  for (const [index, trigger] of pipeline.spec.triggers.entries()) {
    const key = trigger.type === 'manual' ? 'workflow_dispatch' : trigger.type;
    if (Object.hasOwn(on, key)) fail(`/spec/triggers/${index}: duplicate trigger requires reviewed union semantics`);
    if (trigger.cron !== undefined && trigger.type !== 'schedule') fail(`/spec/triggers/${index}/cron: unsupported on ${trigger.type}`);
    if (['manual', 'schedule'].includes(trigger.type) && (trigger.branches || trigger.paths)) {
      fail(`/spec/triggers/${index}: unsupported filtered ${trigger.type}`);
    }
    on[key] = trigger.type === 'schedule' ? [{ cron: trigger.cron }] : Object.fromEntries(
      ['branches', 'paths'].filter(field => trigger[field] !== undefined).map(field => [field, trigger[field]]));
  }
  const stages = new Map(pipeline.spec.stages.map(stage => [stage.id, stage]));
  if (stages.size !== pipeline.spec.stages.length) fail('/spec/stages: duplicate stage');
  const ids = new Set(jobs(pipeline).map(job => job.id));
  const gates = Object.entries(bindings.gates ?? {});
  for (const [id] of gates) {
    if (ids.has(id)) fail(`/jobs/${id}: helper id collision`);
    ids.add(id);
  }
  for (const id of ids) {
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) {
      fail(`/jobs/${id}: unsupported provider job id`);
    }
  }
  const dependencies = {};
  for (const stage of pipeline.spec.stages) {
    if (stage.rollout) fail(`/stages/${stage.id}/rollout: unsupported by ordered-actions/v1; retain inert agent recipe`);
    const preceding = (stage.depends_on ?? []).flatMap(id => {
      if (!stages.has(id)) fail(`/stages/${stage.id}/depends_on: unresolved ${id}`);
      return [...stages.get(id).jobs.map(job => job.id), ...gates.filter(([, binding]) => binding.gate.after === id).map(([gateId]) => gateId)];
    });
    for (const job of stage.jobs) {
      dependencies[job.id] = [...new Set([...(job.depends_on ?? []), ...preceding])];
    }
  }
  for (const [id, binding] of gates) dependencies[id] = binding.needs;
  const active = new Set(); const done = new Set(); const order = [];
  const visit = id => {
    if (!ids.has(id)) fail(`/jobs/${id}: unresolved dependency`);
    if (active.has(id)) fail(`/jobs/${id}: dependency cycle`);
    if (done.has(id)) return;
    active.add(id);
    for (const dependency of dependencies[id] ?? []) visit(dependency);
    active.delete(id); done.add(id); order.push(id);
  };
  for (const id of ids) visit(id);
  for (const environment of environments) {
    if (pipeline.spec.environments.includes(environment.metadata.name)
      && (environment.spec.secrets?.length || environment.spec.protection)) {
      fail(`/environments/${environment.metadata.name}: protected execution requires reviewed approval adapter; unsupported by ordered-actions/v1`);
    }
  }
  return { on, dependencies, order };
}

export function lowerJobExecution(pipeline, environments, bindings) {
  const plan = directExecutionPlan(pipeline, environments, bindings);
  const receipt = resolveJobExecution(pipeline, environments, bindings);
  const workflow = { name: pipeline.metadata.name, on: plan.on,
    ...(bindings.provider === 'github-actions' ? { permissions: { contents: 'read' } } : {}),
    ...(pipeline.spec.env ? { env: pipeline.spec.env } : {}),
    ...(pipeline.spec.concurrency ? { concurrency: concurrency(pipeline.spec.concurrency) } : {}), jobs: {} };
  for (const id of plan.order) {
    const job = jobs(pipeline).find(item => item.id === id);
    const gate = bindings.gates?.[id];
    const resolved = receipt.find(item => job ? item.job === id : item.environment === gate.environment);
    if (!resolved?.execution) fail(`/jobs/${id}: missing execution binding`);
    const output = { ...(job?.name === undefined ? {} : { name: job.name }), 'runs-on': resolved.labels,
      ...(resolved.execution.mode === 'container' ? { container: resolved.execution.image } : {}),
      ...(plan.dependencies[id]?.length ? { needs: plan.dependencies[id] } : {}) };
    if (job) {
      for (const [key, value] of [['env', job.env], ['if', job.if], ['timeout-minutes', job.timeout_minutes],
        ['concurrency', concurrency(job.concurrency)], ['strategy', nativeStrategy(job.strategy)]]) {
        if (value !== undefined) output[key] = value;
      }
      output.steps = (job.steps ?? [job]).map(step => ({ id: step.id,
        ...(step.name === undefined ? {} : { name: step.name }), ...(step.if === undefined ? {} : { if: step.if }),
        ...(step.timeout_minutes === undefined ? {} : { 'timeout-minutes': step.timeout_minutes }),
        env: { ...step.env, CI_BINDING: `${job.id}/${step.id}`, CI_CAPABILITY: step.capability, CI_INPUTS: JSON.stringify(step.inputs ?? {}),
          CI_ENVIRONMENT: resolved.environment, CI_BINDINGS: resolved.bindingsPath,
          ...(job.retry ? { CI_RETRY: JSON.stringify(job.retry) } : {}) }, run: bindings.capability_command }));
    } else {
      output.if = gate.if_condition; output['timeout-minutes'] = gate.timeout_minutes;
      output.steps = [gate.checkout, { id: 'evaluate', env: { CI_GATE: JSON.stringify(gate.gate),
        CI_GATE_BINDING: gate.selector, CI_ENVIRONMENT: gate.environment,
        CI_BINDINGS: bindings.bindings_path ?? 'ci/bindings.json' }, run: bindings.gate_command }];
    }
    workflow.jobs[id] = output;
  }
  // JSON is a YAML subset; keep one invocation per line for reviewable goldens.
  const { jobs: projected, ...header } = workflow;
  const rows = Object.entries(projected).map(([id, value]) => {
    const { steps, ...controls } = value;
    return `    ${JSON.stringify(id)}:${JSON.stringify(controls).slice(0, -1)},"steps":[\n`
      + steps.map(step => `      ${JSON.stringify(step)}`).join(',\n') + '\n    ]}';
  });
  return '# Inert ordered-actions/v1 projection. Runtime and provider acceptance remain unverified.\n'
    + JSON.stringify(header).slice(0, -1) + ',"jobs":{\n' + rows.join(',\n') + '\n}}\n';
}

// Independent source-to-preview assertions supplement the existing invocation,
// matrix and gate checks. No call to lowerJobExecution or serializer equality.
export function checkDirectExecutionDrift(pipeline, environments, bindings, workflows) {
  if (bindings.render_contract !== 'ordered-actions/v1') return;
  const plan = directExecutionPlan(pipeline, environments, bindings);
  for (const workflow of workflows) {
    if (workflow.name !== pipeline.metadata.name || !equal(workflow.on, plan.on)) fail('/spec/triggers: name/event drift');
    const allowed = new Set(['name', 'on', 'jobs', 'env', 'concurrency', 'permissions']);
    if (Object.keys(workflow).some(key => !allowed.has(key))) fail('/workflow: unsupported native control');
    if (!equal(workflow.permissions, bindings.provider === 'github-actions' ? { contents: 'read' } : undefined)) {
      fail('/workflow/permissions: provider permission drift');
    }
    for (const key of ['env', 'concurrency']) {
      const expected = key === 'env' ? pipeline.spec.env : concurrency(pipeline.spec.concurrency);
      if (!equal(workflow[key], expected)) fail(`/spec/${key}: extra or missing control`);
    }
    if (!equal(Object.keys(workflow.jobs ?? {}).sort(), [...plan.order].sort())) fail('/jobs: extra or missing provider job');
    for (const [id, job] of Object.entries(workflow.jobs)) {
      const allowedJob = new Set(['name', 'runs-on', 'container', 'needs', 'steps', 'env', 'if', 'timeout-minutes', 'concurrency', 'strategy']);
      if (Object.keys(job).some(key => !allowedJob.has(key))) fail(`/jobs/${id}: unsupported native control`);
      if (!equal(job.needs ?? [], plan.dependencies[id] ?? [])) fail(`/jobs/${id}: dependency drift`);
      if (bindings.gates?.[id]) {
        if (Object.keys(job).some(key => !['runs-on', 'container', 'needs', 'if', 'timeout-minutes', 'steps'].includes(key))) {
          fail(`/jobs/${id}: unsupported gate control`);
        }
        continue;
      }
      const source = jobs(pipeline).find(item => item.id === id);
      for (const step of job.steps ?? []) {
        if (source.steps && step.env?.CI_BINDING !== `${id}/${step.id}`) fail(`/jobs/${id}/steps/${step.id}: binding selector drift`);
        if (Object.keys(step).some(key => !['id', 'name', 'if', 'timeout-minutes', 'env', 'run'].includes(key))) {
          fail(`/jobs/${id}/steps/${step.id}: unsupported native control`);
        }
      }
    }
  }
}
