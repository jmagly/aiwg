// Draft ConstraintDefinition proposals and adopt them only with a recorded operator answer.
import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const objectSchema = (properties, required = Object.keys(properties)) => ({
  type: 'object', additionalProperties: false, properties, required,
});
function jobCheck(inputName, inputSchema) {
  return {
    phase: 'schema', validator: 'json-schema', target: 'job',
    assertion: {
      type: 'object', required: ['inputs'],
      properties: { inputs: { type: 'object', required: [inputName], properties: { [inputName]: inputSchema } } },
    },
  };
}
function proposal(pattern, name, source, rationale, tradeoff, params, defaults, check) {
  return {
    pattern, source, rationale, tradeoff, params, defaults, check,
    definition: {
      apiVersion: 'constraints.cicd.aiwg.io/v1alpha1', kind: 'ConstraintDefinition',
      metadata: { name, labels: { family: 'proposal', source } },
      spec: { params, rationale, tradeoff, check },
    },
  };
}

const closed = schema => objectSchema(schema.properties, schema.required);
export const proposalCatalog = {
  'concurrency-group-hygiene': proposal(
    'concurrency-group hygiene', 'hygiene.concurrency-groups',
    'GitHub Actions concurrency groups cancel superseded pull-request runs and must not cancel main.',
    'Give each job an explicit concurrency group and cancel only superseded pull-request work.',
    'Pull-request runs may lose intermediate results. Main batches must not be cancelled by a newer push.',
    objectSchema({ cancel_on_pull_request: { type: 'boolean' } }), { cancel_on_pull_request: true },
    jobCheck('concurrency', closed({
      properties: { group: { type: 'string', minLength: 1 }, cancel_in_progress: { enum: [false, 'pull_request'] } },
      required: ['group', 'cancel_in_progress'],
    }))),
  'cache-keys': proposal(
    'cache keys', 'hygiene.cache-keys',
    'Cache keys should include the lockfile so a dependency change cannot reuse a stale cache.',
    'Require a cache key that includes the lockfile identity.',
    'Lockfile changes invalidate the cache and spend extra restore time.',
    objectSchema({ include_lockfile: { const: true } }), { include_lockfile: true },
    jobCheck('cache', closed({
      properties: { key: { type: 'string', minLength: 1 }, includes_lockfile: { const: true } },
      required: ['key', 'includes_lockfile'],
    }))),
  'artifact-retention': proposal(
    'artifact retention', 'hygiene.artifact-retention',
    'Bound artifact retention so build outputs do not accumulate without a review date.',
    'Require an explicit retention window of 1 to 14 days on each job that publishes artifacts.',
    'Short retention drops old artifacts that a later investigation might need.',
    objectSchema({ max_days: { type: 'integer', minimum: 1, maximum: 14 } }), { max_days: 14 },
    jobCheck('artifact', closed({
      properties: { retention_days: { type: 'integer', minimum: 1, maximum: 14 } },
      required: ['retention_days'],
    }))),
  'matrix-pruning': proposal(
    'matrix pruning', 'hygiene.matrix-pruning',
    'Cap pull-request matrix combinations so one push cannot fan out without a bound.',
    'Require a pull-request matrix cap of at most 8 combinations.',
    'A low cap can hide a combination that only fails in the full main matrix.',
    objectSchema({ max_pull_request_combinations: { type: 'integer', minimum: 1, maximum: 8 } }),
    { max_pull_request_combinations: 8 },
    jobCheck('matrix', closed({
      properties: { pull_request_combinations: { type: 'integer', minimum: 1, maximum: 8 } },
      required: ['pull_request_combinations'],
    }))),
  'path-based-job-selection': proposal(
    'path-based job selection', 'hygiene.path-filters',
    'Path filters skip jobs that a change cannot affect; unfiltered pipelines spend runner time on unrelated pushes.',
    'Require the pull-request trigger to declare at least one path filter.',
    'A missing path can skip a job that should have run. Filters need review when the tree layout changes.',
    objectSchema({ event: { const: 'pull_request' } }), { event: 'pull_request' },
    {
      phase: 'schema', validator: 'json-schema', target: 'pipeline',
      assertion: {
        type: 'object', required: ['spec'],
        properties: { spec: { type: 'object', required: ['triggers'], properties: { triggers: {
          type: 'array', contains: { type: 'object', required: ['type', 'paths'], properties: {
            type: { const: 'pull_request' }, paths: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
          } },
        } } } },
      },
    }),
  'flaky-test-quarantine': proposal(
    'flaky-test quarantine', 'hygiene.flake-quarantine',
    'A quarantined test stays visible and is not a required check.',
    'Require each job to declare quarantine state, and forbid a quarantined test from being a required check.',
    'Quarantine can hide a failure until someone owns the repair. The declaration keeps that ownership explicit.',
    objectSchema({ required_check_when_quarantined: { const: false } }), { required_check_when_quarantined: false },
    jobCheck('quarantine', {
      type: 'object', additionalProperties: false, required: ['quarantined', 'required_check'],
      properties: { quarantined: { type: 'boolean' }, required_check: { type: 'boolean' } },
      if: { properties: { quarantined: { const: true } }, required: ['quarantined'] },
      then: { properties: { required_check: { const: false } }, required: ['required_check'] },
    })),
};

export function proposeConstraint(pattern) {
  const found = proposalCatalog[pattern];
  if (!found) throw new Error(`unknown pattern '${pattern}'`);
  return structuredClone(found);
}

export function recordedApproval(approval, proposal, profileName) {
  return Boolean(approval && typeof approval === 'object' && approval.confirmed !== true
    && approval.tool === 'question' && typeof approval.questionId === 'string' && approval.questionId.trim()
    && approval.decision === 'approve' && approval.constraintId === proposal.definition.metadata.name
    && approval.profile === profileName && typeof approval.answer === 'string' && approval.answer.trim());
}

export function adoptProposal(profile, proposal, approval, enforcement = 'advisory') {
  if (!recordedApproval(approval, proposal, profile.metadata.name)) throw new Error('operator approval required');
  if (!['off', 'advisory', 'blocking'].includes(enforcement)) throw new Error(`unknown enforcement '${enforcement}'`);
  const id = proposal.definition.metadata.name;
  if (profile.spec.constraints.some(entry => entry.id === id)) throw new Error(`constraint '${id}' is already in profile`);
  return {
    ...profile, spec: { ...profile.spec, constraints: [...profile.spec.constraints, {
      id, enforcement, params: structuredClone(proposal.defaults), rationale: proposal.rationale,
    }] },
  };
}

function inside(child, parent) {
  const relativePath = relative(resolve(parent), resolve(child));
  return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath));
}

export function commitProfileAdoption({ destinationDir, profile, proposal, approval, shippedRoot, enforcement = 'advisory' }) {
  if (!recordedApproval(approval, proposal, profile.metadata.name)) throw new Error('operator approval required');
  if (!shippedRoot) throw new Error('shipped profile root is required');
  const destination = resolve(destinationDir);
  if (inside(destination, shippedRoot)) throw new Error('shipped profile is read-only; write an operator profile after approval');
  const next = adoptProposal(profile, proposal, approval, enforcement);
  const id = proposal.definition.metadata.name;
  mkdirSync(join(destination, 'constraints'), { recursive: true });
  mkdirSync(join(destination, 'profiles'), { recursive: true });
  writeFileSync(join(destination, 'constraints', `${id}.json`), `${JSON.stringify(proposal.definition, null, 2)}\n`);
  const slug = profile.metadata.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  writeFileSync(join(destination, 'profiles', `${slug}.json`), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
