// Capacity-family checker hooks for the existing opt-in ConstraintProfile host.
const jobs = pipeline => pipeline.spec.stages.flatMap(stage => stage.jobs);
const issue = (subject, message) => ({ subject, message });
const poolSubject = pool => `pool '${pool.name}'`;
const jobSubject = job => `job '${job.id}'`;
const pools = environment => environment.spec.runner.pools ?? [];
function inventory(environment, check) {
  const declared = pools(environment);
  if (!declared.length) return [issue(`environment '${environment.metadata.name}'`, 'runner pool inventory is required')];
  const seen = new Set();
  return declared.flatMap(pool => {
    if (seen.has(pool.name)) return [issue(poolSubject(pool), 'duplicate runner pool name')];
    seen.add(pool.name);
    return check(pool);
  });
}
const selectedPool = (environment, job) => job.runner_pool ?? environment.spec.runner.default_pool;
const selectedLabels = (environment, job) => job.runner_labels
  ?? pools(environment).find(pool => pool.name === selectedPool(environment, job))?.labels
  ?? environment.spec.runner.labels;
// Treat wildcard main matches conservatively: they cannot establish a dedicated non-main pipeline.
const runsOnMain = (pipeline, branch) => pipeline.spec.triggers.some(trigger =>
  trigger.type !== 'pull_request' && (trigger.type !== 'push' || !trigger.branches?.length
    || trigger.branches.some(pattern => pattern === branch || /[*?\[!]/.test(pattern))));

export const capacityValidators = {
  'capacity.spot-first': ({ environment, params }) => inventory(environment, pool => {
    if (pool.capacity_type === 'on-demand' && params.on_demand_pools.includes(pool.name)) return [];
    if (pool.capacity_type !== 'spot') return [issue(poolSubject(pool), 'must use spot; on-demand requires a named critical-pool exception')];
    return pool.spot_weight > pool.zone_weight ? []
      : [issue(poolSubject(pool), 'spot preference must outweigh preferred-zone placement')];
  }),
  'capacity.scale-to-zero': ({ environment, params }) => inventory(environment, pool =>
    pool.minRunners === params.min_runners ? [] : [issue(poolSubject(pool), 'minRunners must explicitly be zero')]),
  'capacity.pool-caps': ({ environment, params }) => inventory(environment, pool => {
    const cap = params.pool_caps[pool.name];
    return Number.isInteger(cap) && Number.isInteger(pool.maxRunners) && pool.maxRunners <= cap
      && Number.isInteger(pool.peak_runners) && pool.maxRunners === pool.peak_runners
      && (pool.minRunners === undefined || pool.minRunners <= pool.maxRunners) ? []
      : [issue(poolSubject(pool), 'set maxRunners to measured peak_runners within the reviewed pool_caps entry')];
  }),
  'capacity.pack-for-consolidation': ({ environment, params }) => inventory(environment, pool =>
    pool.packing_weight >= params.minimum_packing_weight && pool.packing_weight > pool.resource_weight ? []
      : [issue(poolSubject(pool), 'packing weight must exceed resource score and meet minimum_packing_weight')]),
  'capacity.main-pool': ({ pipeline, environment, params }) => {
    const declared = pools(environment);
    const main = declared.find(pool => pool.name === params.main_pool);
    const violations = inventory(environment, () => []);
    if (!main) violations.push(issue(`pool '${params.main_pool}'`, 'dedicated main pool must be declared'));
    // Overlapping routing labels could route main to a pull-request pool despite a logical pool name.
    if (main && declared.some(pool => pool !== main && main.labels.every(label => pool.labels.includes(label)))) {
      violations.push(issue(poolSubject(main), 'main routing labels must distinguish it from other pools'));
    }
    const isMain = runsOnMain(pipeline, params.main_branch);
    const hasPR = pipeline.spec.triggers.some(trigger => trigger.type === 'pull_request');
    for (const job of jobs(pipeline)) {
      const selected = selectedPool(environment, job);
      if ((isMain && selected !== params.main_pool) || ((!isMain || hasPR) && selected === params.main_pool)) {
        violations.push(issue(jobSubject(job), 'main jobs require the dedicated main pool; pull requests require a separate pipeline and pool'));
      }
      if (isMain && main && !main.labels.every(label => selectedLabels(environment, job).includes(label))) {
        violations.push(issue(jobSubject(job), 'main job labels must select the dedicated main pool'));
      }
    }
    return violations;
  },
  'capacity.self-hosted-only': ({ pipeline, environment, params }) => {
    const violations = inventory(environment, pool =>
      pool.labels.includes('self-hosted') && pool.labels.every(label => params.allowed_labels.includes(label)) ? []
        : [issue(poolSubject(pool), 'pool labels must be declared self-hosted labels in allowed_labels')]);
    for (const job of jobs(pipeline)) {
      const pool = pools(environment).find(item => item.name === selectedPool(environment, job));
      const labels = selectedLabels(environment, job);
      if (!pool || !labels.includes('self-hosted') || labels.some(label => !params.allowed_labels.includes(label))
        || !pool.labels.every(label => labels.includes(label))) {
        violations.push(issue(jobSubject(job), 'runner labels must select a declared self-hosted pool using only allowed_labels'));
      }
    }
    return violations;
  },
  'capacity.job-timeouts-are-ceilings': ({ pipeline, params }) => jobs(pipeline).flatMap(job => {
    const multiple = job.timeout_minutes / job.median_minutes;
    return params.min_multiple <= params.max_multiple && Number.isFinite(multiple)
      && multiple >= params.min_multiple && multiple <= params.max_multiple ? []
      : [issue(jobSubject(job), 'explicit timeout_minutes must be 3–5x measured median_minutes; investigate hangs rather than raising the ceiling')];
  }),
};
