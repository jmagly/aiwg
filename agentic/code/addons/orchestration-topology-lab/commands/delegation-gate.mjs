// Offline preregistration only. No executor, provider client or configuration writes.
export const delegationThresholds = {
  orchestrator_peak_context_reduction: { minimum: 0.30 },
  accepted_task_rate_difference: { minimum: -0.05, unit: 'proportion (5 percentage points)' },
  cost_per_accepted_task: { primary: true, flagship_baseline: 'strictly lower', premium_baseline: 'no higher' },
  strategy_comparison: { strategies: ['cost-effective', 'balanced'], criterion: 'confirm the default is the better value' },
  delegation_precision: { minimum: 0.70 },
  contradiction_rate: { comparator: 'no higher than baseline' },
  rework_rate: { comparator: 'no higher than baseline' },
};

export function planDelegationGate(plan) {
  if (plan?.version !== 1 || plan.thresholds_confirmed !== false) throw new Error('Gate requires version 1 and unconfirmed thresholds.');
  if (JSON.stringify(plan.thresholds) !== JSON.stringify(delegationThresholds)) throw new Error('Thresholds must match the unconfirmed #2651 proposal.');
  if (!Array.isArray(plan.task_families) || !['code-change', 'research-synthesis'].every(id => plan.task_families.some(f => f.id === id))) throw new Error('Gate requires code-change and research-synthesis task families.');
  const arms = ['advisory-flagship', 'advisory-premium', 'default-cost-effective', 'default-balanced'];
  if (JSON.stringify(plan.arms?.map(a => a.id)) !== JSON.stringify(arms)) throw new Error('Gate requires both advisory baselines and both default strategies.');
  if (!Number.isSafeInteger(plan.runs_per_task) || plan.runs_per_task < 3) throw new Error('Gate requires at least three runs per task and arm.');
  if (plan.same_prompts !== true || plan.fixed_seeds_where_supported !== true
    || !Array.isArray(plan.seeds) || plan.seeds.length !== plan.runs_per_task || !plan.seeds.every(Number.isSafeInteger)) throw new Error('Gate requires identical prompts and fixed seeds where supported.');
  const rows = [];
  for (const family of plan.task_families) {
    if (!Number.isSafeInteger(family.task_count) || family.task_count < 1 || !family.prompt_set_ref || !family.acceptance_contract_ref) throw new Error('Each family requires tasks and frozen prompt/acceptance references.');
    for (const arm of plan.arms) {
      const sessions = family.task_count * plan.runs_per_task;
      const estimate = arm.planning_estimate;
      if (!estimate || !Number.isSafeInteger(estimate.calls_per_session) || estimate.calls_per_session < 1) throw new Error('Each arm requires a planning call estimate.');
      if (estimate.usd_per_session !== null && (!Number.isFinite(estimate.usd_per_session) || estimate.usd_per_session < 0)) throw new Error('Planning USD must be nonnegative or null.');
      rows.push({ family: family.id, arm: arm.id, sessions,
        estimated_calls: sessions * estimate.calls_per_session,
        estimated_cost_usd: estimate.usd_per_session === null ? null : sessions * estimate.usd_per_session,
        estimate_basis: estimate.basis });
    }
  }
  return { version: 1, mode: 'offline-dry-run', thresholds_confirmed: false, model_calls: 0,
    status: 'NOT RUN', decision: 'No promotion decision; retain current defaults.',
    estimates: rows, estimated_sessions: rows.reduce((sum, row) => sum + row.sessions, 0),
    estimated_model_calls: rows.reduce((sum, row) => sum + row.estimated_calls, 0),
    estimated_cost_usd: rows.some(row => row.estimated_cost_usd === null) ? null : rows.reduce((sum, row) => sum + row.estimated_cost_usd, 0),
    thresholds: Object.entries(delegationThresholds).map(([metric, threshold]) => ({ metric, threshold, raw: null, verdict: 'NOT RUN' })),
    prerequisites: ['Confirm thresholds on #2651 before running.',
      'Freeze the same prompt sets, task environments, integrity checks and independent acceptance contracts across arms.',
      'Record supported seeds; record unsupported seeding as unknown, not reproducible.',
      'Record all attempts, failures, retries, rework, measured worker and orchestrator spend; missing measurements block promotion.',
      'Publish raw per-run observations and pass/fail per threshold for each family; do not hide family regressions in pooled averages.',
      'Record the epic decision with the report link. A failed gate retains advisory; file specific MAST failure-mode follow-ups.'],
    metrics: {
      orchestrator_peak_context: 'Maximum measured orchestrator context per session; compare matched-run family means (baseline - default) / baseline >= 0.30.',
      accepted_task_rate: 'Independently accepted tasks / attempted tasks; default - baseline >= -0.05.',
      cost_per_accepted_task: 'PRIMARY: total observed USD for all attempts, workers and orchestrator / independently accepted tasks; zero accepted or unknown spend is unknown.',
      delegation_precision: 'Correct delegations / all evaluated delegations >= 0.70; no evaluated delegations is unknown.',
      contradiction_rate: 'Contradictions / checked claims; default <= baseline; unknown denominator is unknown.',
      rework_rate: 'Tasks requiring corrective rework / attempted tasks; default <= baseline.',
      strategy: 'Compare cost-effective vs balanced under the same tasks and non-inferiority checks; default must be the better value.',
    } };
}

export function formatDelegationGate(report) {
  return ['# Delegation gate #2651 — offline definition', '',
    'NOT RUN. Thresholds are proposed and unconfirmed. No model calls or default changes.', '',
    `Planning estimate: ${report.estimated_sessions} sessions; ${report.estimated_model_calls} model calls.`,
    `Estimated cost USD: ${report.estimated_cost_usd ?? 'unknown (supply measured prices and planned token budgets before execution)'}.`, '',
    '| Task family | Arm | Planned sessions | Estimated calls | Estimated USD |', '|---|---|---:|---:|---:|',
    ...report.estimates.map(row => `| ${row.family} | ${row.arm} | ${row.sessions} | ${row.estimated_calls} | ${row.estimated_cost_usd ?? 'unknown'} |`), '',
    '| Metric | Proposed threshold | Raw observation | Verdict |', '|---|---|---|---|',
    ...report.thresholds.map(row => `| ${row.metric} | ${JSON.stringify(row.threshold)} | unknown | NOT RUN |`), '',
    'All costs above are illustrative planning scenarios, not observations or price quotes. Retry costs require a revised budget.', '',
    ...report.estimates.map(row => `- ${row.arm} estimate: ${row.estimate_basis}`), '',
    ...Object.entries(report.metrics).map(([metric, definition]) => `- ${metric}: ${definition}`), '',
    ...report.prerequisites.map(item => `- ${item}`), '', report.decision].join('\n');
}
