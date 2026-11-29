// Test a fixed archived judge against typical annotators using paired item/panel resampling.
import { random, digest } from './pilot-files.js';
import { SUBSTITUTION_CAVEAT } from './calibration-authority.js';
import type { Bundle, CalibrationStudy, SubstitutionProtocol, Vote } from './calibration-types.js';

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

// Both agreement terms use the same reference panel; each item receives equal weight.
export function panelDifference(judge: string, labels: string[]): number {
  let humanAgreement = 0;
  for (let i = 0; i < labels.length; i++) for (let j = 0; j < labels.length; j++) {
    if (i !== j) humanAgreement += Number(labels[i] === labels[j]);
  }
  return mean(labels.map(label => Number(judge === label))) - humanAgreement / (labels.length * (labels.length - 1));
}

export function validateSubstitution(study: CalibrationStudy): void {
  const protocol = study.substitution;
  if (!protocol) return;
  const ids = new Set(study.criteria.map(criterion => criterion.id));
  if (Object.keys(protocol.tolerances).some(id => !ids.has(id))) throw new Error('Unknown substitution criterion');
  const evaluator = study.evaluators.find(candidate => candidate.id === protocol.evaluator_id);
  // The collector materializes the declared configuration after validating its empty input.
  if (!study.evaluators.length && !study.votes.length) return;
  if (!evaluator || evaluator.config_digest !== protocol.config_digest) throw new Error('Substitution requires a fixed evaluator configuration');
  for (const field of ['observed_model', 'observed_vendor', 'observed_family', 'revision'] as const) {
    const observed = study.votes.filter(vote => vote.evaluator_id === evaluator.id && vote.status === 'completed')
      .map(vote => vote[field]).filter(value => value && value !== 'unknown');
    if (new Set(observed).size > 1) throw new Error('Substitution cannot pool differing observed judge identities');
  }
}

export function substitutionReport(study: CalibrationStudy, bundles: Bundle[], selected: Map<string, Vote>) {
  const protocol = study.substitution!;
  return {
    protocol, protocol_digest: digest(protocol), caveat: SUBSTITUTION_CAVEAT,
    criteria: Object.fromEntries(study.criteria.map(criterion => {
      const panels: { judge: string; labels: string[] }[] = [];
      const counts = { original_items: bundles.length, missing_or_abstained_judge: 0, small_panels: 0, excluded_human_labels: 0 };
      const annotators = new Set<string>();
      for (const bundle of bundles) {
        const humans = study.humans.filter(human => human.episode_id === bundle.id && human.criterion_id === criterion.id)
          .sort((a, b) => a.annotator.localeCompare(b.annotator, 'en'));
        const assessed = humans.filter(human => Object.hasOwn(criterion.anchors, human.label));
        counts.excluded_human_labels += humans.length - assessed.length;
        const vote = selected.get(`${protocol.evaluator_id}:${bundle.id}:${criterion.id}`);
        if (!vote || vote.status !== 'completed' || !Object.hasOwn(criterion.anchors, vote.label!)) {
          counts.missing_or_abstained_judge++; continue;
        }
        if (assessed.length < protocol.min_panel) { counts.small_panels++; continue; }
        assessed.forEach(human => annotators.add(human.annotator));
        panels.push({ judge: vote.label!, labels: assessed.map(human => human.label) });
      }
      const sizes = panels.map(panel => panel.labels.length);
      const tolerance = protocol.tolerances[criterion.id] ?? null;
      const reason = tolerance === null ? 'No predeclared tolerance for this criterion.'
        : panels.length < protocol.min_items ? 'Too few eligible items with sufficiently large human panels.' : null;
      const result = reason ? { estimate: null, lower_quantile: null, verdict: 'insufficient evidence' as const }
        : bootstrap(panels, protocol, tolerance!);
      return [criterion.id, { ...result, ...counts, tolerance, reason,
        item_count: panels.length, panel_label_count: sizes.reduce((sum, size) => sum + size, 0),
        annotator_count: annotators.size, panel_min: sizes.length ? Math.min(...sizes) : 0,
        panel_max: sizes.length ? Math.max(...sizes) : 0, caveat: SUBSTITUTION_CAVEAT }];
    })),
  };
}

function bootstrap(panels: { judge: string; labels: string[] }[], protocol: SubstitutionProtocol, tolerance: number) {
  const rand = random(protocol.seed);
  const draws: number[] = [];
  for (let iteration = 0; iteration < protocol.resamples; iteration++) {
    let total = 0;
    for (let item = 0; item < panels.length; item++) {
      const panel = panels[Math.floor(rand() * panels.length)];
      const labels = panel.labels.map(() => panel.labels[Math.floor(rand() * panel.labels.length)]);
      total += panelDifference(panel.judge, labels);
    }
    draws.push(total / panels.length);
  }
  draws.sort((a, b) => a - b);
  // Empirical inverse CDF (nearest rank), with no interpolation or adaptive stopping.
  const lower = draws[Math.max(0, Math.ceil(protocol.alpha * draws.length) - 1)];
  return { estimate: mean(panels.map(panel => panelDifference(panel.judge, panel.labels))), lower_quantile: lower,
    verdict: lower > -tolerance ? 'supported' as const : 'not supported' as const };
}
