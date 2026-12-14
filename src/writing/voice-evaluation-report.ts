import { writingFailure, writingStep } from './writing-errors.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluationDesignReadiness, summarizeEvaluationRatings, summarizeEvaluationByStratum } from './voice-evaluation.js';
import { evaluationStudySchema, type EvaluationStudy } from './voice-evaluation-records.js';
import { evaluationReportSchema } from './voice-evaluation-report-schema.js';
import { measureEvaluationControls, measureVoiceDiversity } from './voice-evaluation-metrics.js';
import { scoreVoiceCalibration } from './voice-evaluation-review.js';

import { assessEvaluationFreshness } from './voice-evaluation-freshness.js';

function selectorEvidence(study: EvaluationStudy) {
  const evidence = study.selectorAblations ?? []; const gaps: string[] = [];
  if (!evidence.length) return { complete: false, gaps: ['selector-ablation-evidence-not-supplied'] };
  const p = study.preregistration; const identities = new Set<string>();
  for (const row of evidence) {
    if (!study.manifest.developmentAuthorIds.includes(row.authorId)) throw writingFailure('selector-tuning-requires-development-authors', 'evaluation.selectorAblations', 'Selector tuning requires development authors');
    if (row.selectorPoliciesSha256 !== p.selectorPoliciesSha256) throw writingFailure('selector-policy-hash-mismatch', 'evaluation.selectorAblations', 'Selector policy hash mismatch');
    if (row.budget.limit !== p.budget.limit || row.budget.used > row.budget.limit || row.budget.tokenizerId !== p.budget.tokenizerId || row.budget.tokenizerVersion !== p.budget.tokenizerVersion) throw writingFailure('selector-ablations-require-equal-frozen-budget-tokenizer-limits', 'evaluation.selectorAblations', 'Selector ablations require equal frozen budget/tokenizer limits');
    const key = JSON.stringify([row.authorId, row.sampleCount, row.strategy]);
    if (identities.has(key)) throw writingFailure('duplicate-selector-ablation-cell', 'evaluation.selectorAblations', 'Duplicate selector ablation cell');
    identities.add(key);
  }
  for (const author of [...new Set(evidence.map(r => r.authorId))]) {
    const counts = [...new Set(evidence.filter(r => r.authorId === author).map(r => r.sampleCount))];
    if (counts.length < 2) gaps.push(`sample-counts:${author}`);
    for (const count of counts) for (const strategy of ['random', 'style-varied', 'length-matched', 'topic-matched']) {
      if (!identities.has(JSON.stringify([author, count, strategy]))) gaps.push(`selector:${author}:${count}:${strategy}`);
    }
  }
  return { complete: !gaps.length, gaps };
}
/** Offline analysis of caller-supplied study data; never collects model outputs or human judgments. */
export function analyzeVoiceEvaluation(input: unknown, calibration?: unknown, current?: unknown) {
  const study = evaluationStudySchema.parse(input); const { manifest, stimuli, ratings, assignments, bootstrap } = study;
  const design = evaluationDesignReadiness(manifest, study.preregistration, stimuli);
  const bots = new Set(manifest.judges.map(j => j.id));
  if ([...ratings, ...assignments].some(r => bots.has(r.judgeId))) throw writingFailure('study-outcomes-require-human-judges-score-model-diagnostics-through-calibration', 'evaluation.ratings/assignments', 'Study outcomes require human judges; score model diagnostics through calibration');
  return evaluationReportSchema.parse({ schemaVersion: 1, status: 'advisory', design, selectorAblations: selectorEvidence(study),
    reevaluation: assessEvaluationFreshness(study, current),
    controls: measureEvaluationControls(manifest), diversity: measureVoiceDiversity(manifest, stimuli, bootstrap),
    humanSummaries: summarizeEvaluationRatings(ratings, { manifest, stimuli, assignments }),
    humanStrata: summarizeEvaluationByStratum(manifest, stimuli, ratings, { ...bootstrap, assignments }),
    calibration: calibration === undefined ? null : scoreVoiceCalibration(manifest, calibration),
    limitations: ['Caller declarations and hashes do not authenticate human participation, consent or independence.',
      'Surface metrics are uncalibrated research diagnostics; lexical controls are topic-sensitive by design.',
      'Marginal strata pool other factors. Sparse cells and unknown language/proficiency remain unresolved.',
      'No human-rated quality, power, semantic independence or universal naturalness is established.'],
    publicationGate: false, authorshipCertification: false });
}

export async function voiceEvaluationReport(cwd: string, args: string[]): Promise<string> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (!['--input', '--calibration', '--current', '--json'].includes(key) || flags[key] !== undefined) throw writingFailure('invalid-or-duplicate-evaluation-option', 'evaluation.options', 'Invalid or duplicate evaluation option');
    if (key === '--json') flags[key] = true;
    else { const value = args[++i]; if (!value || value.startsWith('-')) throw writingFailure('evaluation-option-requires-a-file', key, 'Evaluation option requires a file'); flags[key] = value; }
  }
  if (!flags['--input']) throw writingFailure('input-is-required', '--input', '--input is required');
  const load = (field: string) => writingStep(field, async () => JSON.parse(await readFile(path.resolve(cwd, String(flags[field])), 'utf8')) as unknown);
  const study = await load('--input');
  const calibration = flags['--calibration'] ? await load('--calibration') : undefined;
  const current = flags['--current'] ? await load('--current') : undefined;
  const report = analyzeVoiceEvaluation(study, calibration, current);
  if (flags['--json']) return JSON.stringify(report, null, 2);
  return [`Voice evaluation: advisory`, `Design complete: ${report.design.designComplete}; gaps: ${report.design.gaps.length}`,
    `Selector ablations complete: ${report.selectorAblations.complete}`, `Comparable diversity pairs: ${report.diversity.comparisons}`,
    `Re-evaluation: ${report.reevaluation?.slices.filter(s => s.stale).length ?? 0} stale declared slices; gaps: ${report.reevaluation?.gaps.length ?? 0}`,
    `Calibration: ${report.calibration?.status ?? 'not-supplied'}`, 'Human quality: not-established. No publication gate or authorship certification.'].join('\n');
}
