// Bind red-main policy checks to existing CI capabilities and explicit offline audit evidence.
import { assessRecoveryBackpressure } from './recovery-backpressure.mjs';

const jobs = pipeline => pipeline.spec.stages.flatMap(stage => stage.jobs);
const config = job => job.inputs?.recovery ?? {};
const text = value => typeof value === 'string' && value.trim().length > 0;
const strings = value => Array.isArray(value) && value.length > 0 && value.every(text);
const executable = job => job?.capability === 'ci-test' && text(job.inputs?.command) && text(job.inputs?.suite);
const violation = (subject, message) => [{ subject, message }];
const policyJobs = (pipeline, id) => jobs(pipeline).filter(job => executable(job) && config(job).constraint === id);
const redWorkers = pipeline => jobs(pipeline).filter(job => job.capability === 'ci-deploy-handoff'
  && config(job).ships_on_red === true);

function policy(pipeline, id, accepts, message) {
  const candidates = policyJobs(pipeline, id);
  return candidates.length && candidates.every(job => accepts(config(job))) ? []
    : violation(`pipeline '${pipeline.metadata.name}'`, message);
}

function repairBindings(pipeline, deploy) {
  const binding = config(deploy);
  const all = jobs(pipeline);
  const test = all.find(job => job.id === binding.test_job);
  const build = all.find(job => job.id === binding.build_job);
  return { binding, test, build, all };
}

function dependsOn(all, job, target, seen = new Set()) {
  if (!job || seen.has(job.id)) return false;
  seen.add(job.id);
  return (job.depends_on ?? []).some(id => id === target
    || dependsOn(all, all.find(candidate => candidate.id === id), target, seen));
}

export function createRecoveryValidators(evidence = {}) {
  return {
    'recovery.main-green-gate': ({ pipeline, params }) => policy(pipeline, 'recovery.main-green-gate',
      value => value.fix_label === params.fix_label && value.required_verdict === true
        && value.fail_on_red === true && value.rerun_on_green === true,
      'merge path requires a main-green verdict, fix-label exception and automatic re-run on green'),

    'recovery.bisect-revert': ({ pipeline, params }) => policy(pipeline, 'recovery.bisect-revert',
      value => value.max_in_flight === params.max_in_flight && value.freeze_batch === true
        && value.rerun_failures === true && value.bisect_frozen_range === true
        && value.propose_reverts === true && value.auto_merge_on_original_checks === true
        && strings(value.original_checks),
      'require frozen single-flight recovery, flake re-runs, frozen-range bisect and auto-merge only on original checks'),

    'recovery.keep-migrations': ({ pipeline, phase }) => {
      const findings = policy(pipeline, 'recovery.keep-migrations',
        value => value.preserve_shipped === true && value.forward_fix_new_migration === true,
        'require a shipped-migration check and a forward fix in a new migration');
      if (phase !== 'audit-time') return findings;
      const { shippedMigrations: shipped, proposedMigrations: proposed } = evidence;
      const inventory = values => Array.isArray(values) && values.every(item => text(item?.path) && text(item?.digest))
        && new Set(values.map(item => item.path)).size === values.length;
      if (!inventory(shipped) || !inventory(proposed)) return [...findings,
        ...violation('shipped migrations', 'shipped/proposed migration inventories unavailable or invalid')];
      for (const migration of shipped) {
        const next = proposed.find(item => item.path === migration.path);
        if (!next || next.digest !== migration.digest) findings.push({ subject: `migration '${migration.path}'`,
          message: next ? 'revert modifies a shipped migration; add a new migration' : 'revert deletes a shipped migration' });
      }
      return findings;
    },

    'recovery.repair-ships-on-red': ({ pipeline, params }) => {
      const findings = [];
      const deploys = redWorkers(pipeline);
      for (const worker of params.repair_workers) {
        if (!deploys.some(job => config(job).worker === worker)) findings.push({ subject: `worker '${worker}'`,
          message: 'missing build/deploy path that ships on red' });
      }
      for (const deploy of deploys) {
        const { binding, test, build, all } = repairBindings(pipeline, deploy);
        if (!text(binding.worker) || !executable(test) || config(test).worker !== binding.worker
            || build?.capability !== 'docker-build'
            || !build.depends_on?.includes(test.id) || !dependsOn(all, deploy, build.id)) findings.push({ subject: `job '${deploy.id}'`,
          message: 'repair build must depend on its own worker test suite' });
      }
      return findings;
    },

    'recovery.repair-migrates-with-repair': ({ pipeline }) => {
      const findings = [];
      for (const deploy of redWorkers(pipeline)) {
        const { binding, build, all } = repairBindings(pipeline, deploy);
        const migration = all.find(job => job.id === binding.pre_deploy_migration);
        if (!text(binding.worker) || build?.capability !== 'docker-build' || !executable(migration)
            || config(migration).worker !== binding.worker || config(migration).build_job !== build.id
            || migration.inputs.suite !== 'pre-deploy-migration'
            || !migration.depends_on?.includes(build.id) || !deploy.depends_on?.includes(migration.id)) {
          findings.push({ subject: `job '${deploy.id}'`,
            message: 'repair shipping on red requires its own pre-deploy migration after its build and before deploy' });
        }
      }
      return findings;
    },

    'recovery.backpressure-bound': ({ pipeline, params }) => {
      const result = assessRecoveryBackpressure(evidence.runHistory, params.alert_threshold);
      if (result.status === 'unavailable') return violation(`pipeline '${pipeline.metadata.name}'`,
        `backpressure inputs lambda, T, p, r unavailable: ${result.reason}`);
      return result.alert ? violation(`pipeline '${pipeline.metadata.name}'`,
        `weekly lambda*p*r=${result.load} exceeds ${params.alert_threshold}; inputs=${JSON.stringify(result.inputs)}; n=${result.n}`) : [];
    },

    'recovery.fix-forward': ({ pipeline }) => policy(pipeline, 'recovery.fix-forward',
      value => value.default_response === 'small-fix-forward' && value.revert_when_cleaner === true
        && value.issue_when_not_immediate === true,
      'require small fix-forward by default, cleaner reverts and an issue for delayed repairs'),
  };
}

export const recoveryValidators = createRecoveryValidators();
