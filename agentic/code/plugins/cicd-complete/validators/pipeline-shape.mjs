// Check pipeline-shape policy against inert GitHub Actions previews and reviewed adapter bindings.
import { isDeepStrictEqual } from 'node:util';
const PR = "${{ github.event_name == 'pull_request' }}";
const MAIN = "${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}";
const GROUP = '${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}';
const TREE = '${{ needs.qualification.outputs.tree }}';
const BUILD_IF = "${{ steps.registry.outputs.exists == 'false' && steps.registry.outputs.changed == 'true' }}";
const list = value => value === undefined ? [] : Array.isArray(value) ? value : [value];
const steps = job => list(job?.steps);
const invocations = job => steps(job).filter(step => step.env?.CI_CAPABILITY);
const violation = (subject, message) => ({ subject, message });
const jobSubject = id => `job '${id}'`;
const parse = value => { try { return JSON.parse(value); } catch { return null; } };
const checkout = job => steps(job).find(step => step.uses?.startsWith('actions/checkout@'));
const guarded = (job, condition) => job?.if === condition && !job['continue-on-error']
  && steps(job).every(step => !step['continue-on-error']);
const input = step => parse(step?.env?.CI_INPUTS) ?? {};
const mainRoles = new Set(['qualification', 'image', 'publish', 'main-gate']);
const prRoles = new Set(['static', 'contracts', 'merge', 'pr-gate']);

function inspect(pipeline, workflows, bindings) {
  const errors = [];
  if (bindings?.provider !== 'github-actions' || !pipeline.spec.render.targets.includes('github-actions')) {
    errors.push(violation('pipeline-shape bindings', 'requires a reviewed github-actions provider binding'));
  }
  if (workflows.length !== 1 || !workflows[0]?.jobs || !workflows[0]?.on) {
    errors.push(violation('pipeline-shape preview', 'supply exactly one combined PR/main GitHub Actions workflow'));
    return { errors, workflow: {}, jobs: {}, roles: {}, bindings };
  }
  const workflow = workflows[0];
  const jobs = workflow.jobs;
  const roles = bindings?.jobs ?? {};
  if (pipeline.spec.triggers.length !== 2 || !['push', 'pull_request'].every(type => {
    const trigger = pipeline.spec.triggers.find(item => item.type === type);
    return trigger && JSON.stringify(trigger.branches) === '["main"]' && !trigger.paths;
  })) errors.push(violation('pipeline triggers', 'review an unfiltered main push and main-targeted PR trigger in the source'));
  for (const [id, job] of Object.entries(jobs)) {
    const role = roles[id]?.role;
    if (!mainRoles.has(role) && !prRoles.has(role)) errors.push(violation(jobSubject(id), 'missing or unknown reviewed placement'));
    else if (!guarded(job, mainRoles.has(role) ? MAIN : PR)) {
      errors.push(violation(jobSubject(id), 'requires an exact event/branch guard and failure propagation'));
    }
  }
  for (const id of Object.keys(roles)) if (!jobs[id]) errors.push(violation(jobSubject(id), 'binding has no rendered job'));
  for (const stage of pipeline.spec.stages) for (const source of stage.jobs) {
    const projected = invocations(jobs[source.id]);
    if (projected.some(step => step.run !== bindings.capability_command)) errors.push(violation(jobSubject(source.id), 'requires the reviewed capability adapter command'));
    if (!projected.some(step => step.env.CI_CAPABILITY === source.capability
      && Object.entries(source.inputs ?? {}).every(([key, value]) => isDeepStrictEqual(input(step)[key], value)))) {
      errors.push(violation(jobSubject(source.id), 'source capability or inputs are missing from preview'));
    }
    const dependencies = [...(source.depends_on ?? []), ...(stage.depends_on ?? []).flatMap(id =>
      pipeline.spec.stages.find(item => item.id === id)?.jobs.map(item => item.id) ?? [id])];
    if (dependencies.some(id => !list(jobs[source.id]?.needs).includes(id))) {
      errors.push(violation(jobSubject(source.id), 'source job and stage dependencies must survive projection'));
    }
  }
  return { errors, workflow, jobs, roles, bindings };
}
const selected = (context, ...roles) => Object.entries(context.jobs).filter(([id]) => roles.includes(context.roles[id]?.role));
const required = (entries, role) => entries.length ? [] : [violation(`pipeline '${role}'`, `missing ${role} jobs`)];

const checks = {
  'pr.verdict-budget'(context, params) {
    const entries = selected(context, ...params.allowed_jobs);
    const errors = required(entries, 'PR verdict');
    for (const [id, job] of entries) {
      const commands = invocations(job);
      if (commands.length !== 1 || steps(job).some(step => step.run && !commands.includes(step)) || commands.some(step => !['ci-lint', 'ci-test'].includes(step.env.CI_CAPABILITY)
        || (step.env.CI_CAPABILITY === 'ci-test' && input(step).suite !== 'contracts'))
        || !Number.isInteger(job['timeout-minutes']) || job['timeout-minutes'] <= 0
        || job['timeout-minutes'] * 60 > params.max_job_seconds || job.strategy) {
        errors.push(violation(jobSubject(id), 'only bounded static/contracts verdicts may run on PRs; full suites belong on main'));
      }
    }
    for (const [id] of selected(context, 'static', 'contracts')) if (!params.allowed_jobs.includes(context.roles[id].role)) {
      errors.push(violation(jobSubject(id), 'PR verdict class is not allowed by the profile'));
    }
    for (const [id, job] of selected(context, 'pr-gate', 'merge')) {
      if (!Number.isInteger(job['timeout-minutes']) || job['timeout-minutes'] <= 0
        || job['timeout-minutes'] * 60 > params.max_job_seconds
        || steps(job).some(step => step.run && (context.roles[id].role === 'merge'
          ? step.run !== context.bindings.merge_command
          : step.run !== context.bindings.gates?.[parse(step.env?.CI_GATE)?.pack]))) {
        errors.push(violation(jobSubject(id), 'PR control helpers must also fit the running job budget'));
      }
    }
    const budget = steps(context.jobs['verdict-budget']).find(step => parse(step.env?.CI_GATE)?.pack === 'aiwg:cicd-complete/build-time-budget');
    if (parse(budget?.env?.CI_GATE)?.parameters?.maxBuildSeconds !== params.max_job_seconds) {
      errors.push(violation("gate 'verdict-budget'", 'bind build-time-budget to running time, excluding runner wait'));
    }
    return errors;
  },
  'pr.oversize-moves-to-main'(context, params) {
    const records = context.bindings.slow_checks;
    if (!Array.isArray(records)) return [violation('slow-check inventory', 'provide a reviewed inventory (empty is explicit)')];
    return records.flatMap(record => {
      const job = context.jobs[record.job];
      return context.roles[record.job]?.role === 'qualification' && record.issue_label === params.issue_label
        && typeof record.issue === 'string' && /^(#\d+|https:\/\/\S+)$/.test(record.issue)
        && invocations(job).some(step => input(step).command === record.command && record.command?.trim())
        ? [] : [violation(jobSubject(record.job), 'oversize check must retain its command on main and a labelled issue reference')];
    });
  },
  'pr.cancel-superseded'({ workflow }) {
    return workflow.concurrency?.group === GROUP && workflow.concurrency?.['cancel-in-progress'] === PR
      && workflow.on?.pull_request ? [] : [violation('PR concurrency', 'group by pull request and cancel superseded PR heads only')];
  },
  'main.single-flight-batches'(context) {
    const { workflow } = context;
    const errors = required(selected(context, 'qualification'), 'main qualification');
    if (JSON.stringify(workflow.on?.push?.branches) !== '["main"]' || workflow.on.push.paths || workflow.on.push['paths-ignore']
      || workflow.concurrency?.group !== GROUP || workflow.concurrency?.['cancel-in-progress'] !== PR) {
      errors.push(violation('main concurrency', 'serialize all main pushes with one active and newest pending; never cancel main or filter its commits'));
    }
    const qualification = context.jobs.qualification;
    if (context.roles.qualification?.role !== 'qualification' || checkout(qualification)?.with?.ref !== '${{ github.sha }}'
      || checkout(qualification)?.with?.['fetch-depth'] !== 0 || qualification?.strategy
      || !invocations(qualification).some(step => step.env.CI_CAPABILITY === 'ci-test'
        && input(step).suite === 'full' && typeof input(step).command === 'string' && input(step).command.trim())) {
      errors.push(violation("job 'qualification'", 'qualify the entire landed tree with full history in one batch'));
    }
    return errors;
  },
  'main.publish-qualified-tree'(context) {
    const errors = required(selected(context, 'publish'), 'release publication');
    const qualification = context.jobs.qualification;
    const tree = steps(qualification).find(step => step.id === 'tree');
    if (qualification?.outputs?.tree !== '${{ steps.tree.outputs.tree }}'
      || tree?.run !== 'echo "tree=$(git rev-parse HEAD^{tree})" >> "$GITHUB_OUTPUT"') {
      errors.push(violation("job 'qualification'", 'export the exact tested git tree as an immutable output'));
    }
    for (const [id, job] of selected(context, 'publish', 'image')) {
      if (!list(job.needs).includes('qualification') || job.env?.CI_QUALIFIED_TREE !== TREE
        || checkout(job)?.with?.ref !== '${{ github.sha }}' || !guarded(job, MAIN)) {
        errors.push(violation(jobSubject(id), 'release path must depend on green qualification and consume its exact tree'));
      }
    }
    for (const [id, job] of selected(context, 'publish')) {
      if (!list(job.needs).includes('image') || !invocations(job).some(step => step.env.CI_CAPABILITY === 'docker-push'
        && input(step).image === '${{ needs.image.outputs.image }}')) {
        errors.push(violation(jobSubject(id), 'publish only the qualified image output, never a mutable branch tag'));
      }
    }
    return errors;
  },
  'build.registry-is-cache'(context) {
    const entries = selected(context, 'image');
    const errors = required(entries, 'registry cache');
    for (const [id, job] of entries) {
      const lookupIndex = steps(job).findIndex(step => step.id === 'registry' && step.run === context.bindings.registry_command
        && step.env?.CI_TREE === TREE && step.env?.CI_TAG === 'tree-hash');
      const buildIndex = steps(job).findIndex(step => step.env?.CI_CAPABILITY === 'docker-build');
      const build = steps(job)[buildIndex];
      if (!context.bindings.registry_command?.trim() || lookupIndex < 0 || buildIndex <= lookupIndex || build?.if !== BUILD_IF
        || JSON.stringify(input(build).tags) !== '["${{ steps.registry.outputs.image }}"]'
        || job.outputs?.image !== '${{ steps.registry.outputs.image }}'
        || !guarded(job, MAIN)) {
        errors.push(violation(jobSubject(id), 'lookup the content tree tag first; build only an absent, changed image on main'));
      }
    }
    for (const [id, job] of Object.entries(context.jobs)) {
      for (const step of invocations(job)) {
        const role = { 'docker-build': 'image', 'docker-push': 'publish' }[step.env.CI_CAPABILITY];
        if (role && context.roles[id]?.role !== role) errors.push(violation(jobSubject(id), 'image work requires its qualified main release placement'));
      }
    }
    return errors;
  },
  'merge.label-gated'(context, params) {
    const entries = selected(context, 'merge');
    const errors = required(entries, 'label merge');
    const verdicts = selected(context, 'static', 'contracts', 'pr-gate').map(([id]) => id);
    if (!context.workflow.on?.pull_request?.types?.includes('labeled')
      || !context.workflow.on.pull_request.types.includes('synchronize')) errors.push(violation('PR triggers', 'merge evaluation requires labeled and synchronize events'));
    for (const [id, job] of entries) {
      const step = steps(job).find(step => step.run === context.bindings.merge_command);
      const merge = parse(step?.env?.CI_MERGE);
      if (!context.bindings.merge_command?.trim() || !verdicts.every(verdict => list(job.needs).includes(verdict)) || !merge
        || merge.label !== params.label || merge.head !== '${{ github.event.pull_request.head.sha }}'
        || merge.recheck_head_and_verdicts !== true || !guarded(job, PR)) {
        errors.push(violation(jobSubject(id), 'recheck label and passing verdicts on the exact current head before conditional merge'));
      }
    }
    return errors;
  },
  'gates.laptop-reproducible'(context, _params, pipeline) {
    const gates = [...(pipeline.spec.gates ?? []), ...pipeline.spec.stages.flatMap(stage => stage.rollout?.gates ?? [])];
    const errors = [];
    for (const gate of gates) {
      const command = context.bindings.gates?.[gate.pack];
      const upstream = pipeline.spec.stages.find(stage => stage.id === gate.after)?.jobs.map(job => job.id) ?? [];
      if (typeof command !== 'string' || !command.trim()
        || !Object.values(context.jobs).some(job => steps(job).some(step => step.run === command
          && isDeepStrictEqual(parse(step.env?.CI_GATE), gate))
          && upstream.length && upstream.every(id => list(job.needs).includes(id)))) {
        errors.push(violation(`gate '${gate.pack}'`, 'provide the identical local command and complete gate parameters in the preview'));
      }
    }
    for (const [id, job] of Object.entries(context.jobs)) for (const step of steps(job)) {
      if (step.env?.CI_GATE && context.bindings.gates?.[parse(step.env.CI_GATE)?.pack] !== step.run) {
        errors.push(violation(jobSubject(id), 'every rendered gate needs its reviewed laptop command'));
      }
    }
    return errors;
  },
};

export function pipelineShapeValidators({ workflows = [], shapeBindings = {} } = {}) {
  return Object.fromEntries(Object.entries(checks).map(([id, check]) => [id, ({ pipeline, params }) => {
    const context = inspect(pipeline, workflows, shapeBindings);
    return context.errors.length ? context.errors : check(context, params, pipeline);
  }]));
}
