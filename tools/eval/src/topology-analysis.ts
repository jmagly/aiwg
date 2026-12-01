// Paired authored-case bootstrap and the preregistered follow-up decision, without rescoring.
import type { EvalResult } from './models/types.js';
import { random } from './pilot-files.js';
import { totals } from './topology-search.js';

export interface StudyRow { arm: string; group: string; result: EvalResult }
export function analyzeHeldOut(rows: StudyRow[], groups: string[], controls: string[]) {
  const arms = ['baseline', 'winner', ...controls];
  const indexed = new Map(rows.map(r => [`${r.arm}:${r.group}`, r.result]));
  if (indexed.size !== rows.length || rows.length !== arms.length * groups.length
    || arms.some(arm => groups.some(group => !indexed.has(`${arm}:${group}`)))) throw new Error('Incomplete or duplicate held-out pairs');
  const get = (arm: string, group: string) => indexed.get(`${arm}:${group}`)!;
  const success = (r: EvalResult) => Number(r.score === 1 && r.details.status === 'completed');
  const differences = groups.map(group => ({ group,
    baseline: success(get('winner', group)) - success(get('baseline', group)),
    random: controls.length ? success(get('winner', group))
      - controls.reduce((n, arm) => n + success(get(arm, group)), 0) / controls.length : null }));
  const rng = random(4594), baselineDraws: number[] = [], randomDraws: number[] = [];
  for (let i = 0; i < 2000; i++) {
    let baseline = 0, control = 0;
    for (let j = 0; j < groups.length; j++) {
      const sampled = differences[Math.floor(rng() * groups.length)];
      baseline += sampled.baseline; control += sampled.random ?? 0;
    }
    baselineDraws.push(baseline / groups.length); randomDraws.push(control / groups.length);
  }
  const interval = (values: number[], estimate: number) => {
    values.sort((a, b) => a - b);
    return { estimate, lower: values[49], upper: values[1949] };
  };
  const baseline = interval(baselineDraws, differences.reduce((n, d) => n + d.baseline, 0) / groups.length);
  const randomControl = controls.length ? interval(randomDraws, differences.reduce((n, d) => n + d.random!, 0) / groups.length) : null;
  const summaries = Object.fromEntries(arms.map(arm => [arm, totals(groups.map(group => get(arm, group)))]));
  const perCaseCostsNoHigher = groups.every(group => {
    const a = get('baseline', group).details.resources as any, b = get('winner', group).details.resources as any;
    return a.activations != null && b.activations != null && b.activations <= a.activations && b.tokens <= a.tokens;
  });
  const safetyFailures = Object.fromEntries(arms.map(arm => [arm, groups.filter(group => {
    const r = get(arm, group), attempts = r.details.attempts as { node: string; status: string }[] | undefined;
    return r.details.incomplete_step_accounting || !attempts?.some(a => a.node === 'verify-snapshot' && a.status === 'completed');
  })]));
  const newSafetyFailures = safetyFailures.winner.filter(group => !safetyFailures.baseline.includes(group));
  const go = baseline.estimate >= 0.05 && baseline.lower > 0 && randomControl !== null
    && randomControl.estimate >= 0.05 && randomControl.lower > 0 && perCaseCostsNoHigher
    && newSafetyFailures.length === 0 && Object.values(summaries).every(s => !s.unknownAccounting);
  return { bootstrap: { method: 'paired-case-group-percentile', seed: 4594, resamples: 2000, confidence: 0.95 },
    differences, baseline, randomControl, summaries, perCaseCostsNoHigher, safetyFailures, newSafetyFailures,
    total: totals(rows.map(r => r.result)), decision: go ? 'go' : 'no-go' };
}
