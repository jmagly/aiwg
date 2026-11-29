// Report selected-profile compliance through the existing constraint validators.
import { resolveEnvironmentConstraints, validateConstraints } from './constraints.mjs';
import { createRecoveryValidators } from './recovery.mjs';
import { assessRecoveryBackpressure } from './recovery-backpressure.mjs';

/** Provider fields the installed renderers cannot carry. Matches the capacity limits fixture. */
export const providerExpressibility = {
  'github-actions': { scaling: 'ARC adapter required', scheduler: 'not expressible' },
  'gitea-actions': { scaling: 'not expressible', scheduler: 'not expressible' },
  'gitlab-ci': { workflow: 'not expressible' },
};

const SCALING = new Set(['capacity.scale-to-zero', 'capacity.pool-caps']);
const SCHEDULER = new Set(['capacity.spot-first', 'capacity.pack-for-consolidation']);
const METRICS = [
  ['runnerMinutesPerPullRequest', 'runner-minutes per pull request'],
  ['runnerMinutesPerMainBatch', 'runner-minutes per main batch'],
  ['onDemandShare', 'share of on-demand capacity'],
  ['idleRunnerSeconds', 'idle-runner time'],
  ['queueWaitSeconds', 'queue wait'],
];
const HINTS = {
  'capacity.job-timeouts-are-ceilings': ['timeout-minutes', 'timeout_minutes'],
  'capacity.self-hosted-only': ['self-hosted'],
  'capacity.main-pool': ['runs-on', 'runner_pool'],
  'capacity.spot-first': ['capacity_type'],
  'capacity.scale-to-zero': ['minRunners'],
  'capacity.pool-caps': ['maxRunners'],
  'capacity.pack-for-consolidation': ['packing_weight'],
};

export function expressibility(id, provider, limits = providerExpressibility) {
  const entry = limits?.[provider];
  if (!entry) return null;
  if (entry.workflow === 'not expressible') return { provider, field: 'workflow' };
  if (entry.scaling === 'not expressible' && SCALING.has(id)) return { provider, field: 'scaling' };
  if (entry.scheduler === 'not expressible' && SCHEDULER.has(id)) return { provider, field: 'scheduler' };
  return null;
}

function measured(history) {
  return Object.fromEntries(METRICS.map(([key, label]) => {
    const value = history?.[key];
    return [key, Number.isFinite(value) && value >= 0
      ? { label, status: 'measured', value }
      : { label, status: 'unavailable', value: null }];
  }));
}

function locate(needles, files) {
  const patterns = needles.filter(Boolean).map(needle => new RegExp(
    needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  for (const file of files) {
    const lines = String(file.text ?? '').split(/\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (patterns.some(pattern => pattern.test(lines[index]))) return [{ file: file.path, line: index + 1 }];
    }
  }
  return [];
}

function evidenceFor(id, diagnostics, files) {
  const subjects = diagnostics.map(item => item.subject?.match(/'([^']+)'/)?.[1]).filter(Boolean);
  const located = locate(subjects, files);
  if (located.length) return located;
  const hinted = locate(HINTS[id] ?? [], files);
  if (hinted.length) return hinted;
  return files[0] ? [{ file: files[0].path, line: 1 }] : [];
}

function cell(value) {
  return String(value ?? 'none').replace(/\|/g, '/').replace(/\n/g, ' ');
}

export function assessConstraintProfile(pipeline, environments, registry, options = {}) {
  const phase = options.phase ?? 'audit-time';
  const history = options.history ?? null;
  const evidence = options.evidence ?? (history?.runHistory || history?.shippedMigrations || history?.proposedMigrations
    ? { shippedMigrations: history.shippedMigrations, proposedMigrations: history.proposedMigrations, runHistory: history.runHistory }
    : null);
  const validators = { ...(evidence ? createRecoveryValidators(evidence) : {}), ...options.validators };
  const result = validateConstraints(pipeline, environments, registry, {
    phase, validators, workflows: options.workflows ?? [], shapeBindings: options.shapeBindings ?? {},
  });
  const files = options.evidenceFiles ?? [];
  const diagnostics = new Map();
  for (const item of result.diagnostics) diagnostics.set(item.id, [...(diagnostics.get(item.id) ?? []), item]);
  const constraints = [];
  for (const environment of environments) {
    for (const entry of resolveEnvironmentConstraints(environment, registry)) {
      const found = diagnostics.get(entry.id) ?? [];
      const gap = entry.enforcement === 'off' ? null : expressibility(entry.id, options.provider);
      const status = entry.enforcement === 'off' ? 'off' : gap ? 'not-expressible' : found.length ? 'violated' : 'met';
      const violations = found.map(item => ({ subject: item.subject, message: item.message, evidence: locate([item.subject?.match(/'([^']+)'/)?.[1]], files) }));
      constraints.push({
        id: entry.id, enforcement: entry.enforcement, environment: environment.metadata.name, status, params: entry.params,
        violations, evidence: evidenceFor(entry.id, found, files), expressibility: gap,
        fix: gap ? `${entry.id} is not expressible for ${gap.field} on ${gap.provider}` : found[0]?.message ?? null,
      });
    }
  }
  return {
    profiles: [...new Set(environments.flatMap(environment => (environment.spec?.constraints ?? []).map(item => item.profile)))],
    phase, provider: options.provider ?? null, valid: result.valid, constraints,
    cost: { metrics: measured(history), backpressure: assessRecoveryBackpressure(history?.runHistory, history?.alertThreshold) },
  };
}

export function auditFindings(assessment) {
  return {
    findings: assessment.constraints.filter(item => item.status === 'violated' && item.enforcement === 'blocking'),
    recommendations: assessment.constraints.filter(item => item.status === 'violated' && item.enforcement === 'advisory'),
    notExpressible: assessment.constraints.filter(item => item.status === 'not-expressible'),
  };
}

export function redMainRecoverySuggestions(assessment) {
  const suggestions = [];
  for (const item of assessment.constraints ?? []) {
    if (item.enforcement === 'off') continue;
    if (item.id === 'recovery.main-green-gate' && item.params?.fix_label) {
      suggestions.push({ id: item.id, action: `suggest the ${item.params.fix_label} label for the repair and keep ordinary merges blocked while main is red` });
    }
    if (item.id === 'recovery.fix-forward') {
      suggestions.push({ id: item.id, action: 'suggest a small fix-forward change, or a cleaner revert with an owned follow-up issue' });
    }
  }
  return suggestions;
}

export function renderAssessmentReport(assessment) {
  const audit = auditFindings(assessment);
  const row = item => `| ${cell(item.id)} | ${cell(item.enforcement)} | ${cell(item.status)} | ${cell(item.evidence.map(hit => `${hit.file}:${hit.line}`).join('; ') || (item.expressibility ? `not expressible: ${item.expressibility.provider} ${item.expressibility.field}` : 'none'))} | ${cell(item.fix)} |`;
  const list = (items, empty) => items.length ? items.map(item => `- \`${item.id}\`: ${cell(item.fix)}`) : [empty];
  const metrics = Object.values(assessment.cost.metrics).map(metric =>
    `| ${metric.label} | ${metric.status === 'measured' ? metric.value : 'unavailable'} | ${metric.status} |`);
  const pressure = assessment.cost.backpressure;
  const inputs = pressure.status === 'unavailable'
    ? 'unavailable'
    : `lambda=${pressure.inputs.lambda}; T=${pressure.inputs.T}; p=${pressure.inputs.p}; r=${pressure.inputs.r}; load=${pressure.load}; n=${pressure.n}`;
  return [
    '# CI assessment report',
    '',
    '## Opt-in profile compliance (#4529)',
    '',
    '| Constraint | Enforcement | Status | Evidence | Fix |',
    '|---|---|---|---|---|',
    ...assessment.constraints.map(row),
    '',
    '## Audit disposition (#4529)',
    '',
    '### Findings',
    ...list(audit.findings, '- none'),
    '',
    '### Recommendations',
    ...list(audit.recommendations, '- none'),
    '',
    '### Not expressible',
    ...list(audit.notExpressible, '- none'),
    '',
    '## Reliability, duration and cost baseline',
    '',
    '| Metric | Value | Status |',
    '|---|---|---|',
    ...metrics,
    `| backpressure inputs | ${cell(inputs)} | ${pressure.status} |`,
    '',
  ].join('\n');
}
