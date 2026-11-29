// Exercise alternative-annotator calibration using archived synthetic votes only.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Command } from 'commander';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { calibrate, calibrationMarkdown, makeBundles } from '../../../tools/eval/src/calibration.js';
import { panelDifference } from '../../../tools/eval/src/calibration-substitution.js';
import { registerJudgeCollector } from '../../../tools/eval/src/judge-cli.js';
import { collectJudges } from '../../../tools/eval/src/judge-collect.js';
import { runOfflinePilot } from '../../../tools/eval/src/pilot.js';
import { digest } from '../../../tools/eval/src/pilot-files.js';
import { validateEvalContract } from '../../../tools/eval/src/contracts.js';
import type { CalibrationStudy, FixedOutput } from '../../../tools/eval/src/calibration-types.js';

const fixture = JSON.parse(await readFile('test/fixtures/eval-pilot/substitution.json', 'utf8'));
let records: FixedOutput[];
let template: CalibrationStudy;
beforeAll(async () => {
  records = (await runOfflinePilot('tools/eval/datasets/composition-pilot.json', 'test/fixtures/eval-pilot')).pilot!.records;
  template = JSON.parse(await readFile('test/fixtures/eval-pilot/calibration.v1.json', 'utf8'));
});
afterEach(() => vi.restoreAllMocks());

function freeze(study: CalibrationStudy) {
  const { evaluators, votes, humans, adjudications, collection, commitment, ...frozen } = study;
  study.commitment = digest(frozen);
}
function sample(name = 'pass') {
  const scenario = fixture.cases.find((entry: { name: string }) => entry.name === name);
  const study = structuredClone(template);
  const config = { id: 'fixed', version: '1', treatment: 'single' as const, observed_model: 'synthetic',
    observed_vendor: 'fixture', observed_family: 'fixture', revision: '1', prompt: study.prompt, settings: {}, examples: [] };
  study.evaluators = [{ ...config, prompt_digest: digest(config.prompt), config_digest: digest(config) }];
  study.substitution = { method: 'hierarchical-paired-percentile', metric: 'exact-agreement', evaluator_id: 'fixed',
    config_digest: digest(config), seed: fixture.seed, resamples: fixture.resamples, alpha: fixture.alpha,
    min_items: fixture.min_items, min_panel: fixture.min_panel, tolerances: { Q1: fixture.tolerance } };
  makeBundles(records, study).filter(bundle => bundle.split === 'held-out').slice(0, scenario.items).forEach((bundle, item) => {
    const base = { episode_id: bundle.id, bundle_digest: bundle.digest, criterion_id: 'Q1', criterion_version: '1',
      evidence: ['output'], rationale: 'Synthetic fixture; no empirical reliability claim.' };
    study.votes.push({ ...base, evaluator_id: 'fixed', config_digest: digest(config), execution_id: `vote-${item}`, retry_of: null,
      status: 'completed', label: scenario.judge, critical_flags: [], raw_response: scenario.judge, raw_digest: digest(scenario.judge),
      cost_usd: 0, tokens: 0, latency_ms: 0, option_order: ['MET', 'UNMET'], confidence: null });
    scenario.panels[item % scenario.panels.length].forEach((label: string, annotator: number) => {
      study.humans.push({ ...base, label, annotator: `item-${item}-human-${annotator}`, blinded: true });
    });
  });
  freeze(study);
  return study;
}

describe('T-OG-10 alternative annotator substitution (synthetic, partial)', () => {
  it.each(fixture.cases)('reproduces $name with varying unpaired panels', ({ name, expected }) => {
    const study = sample(name);
    const report = calibrate(study, records);
    expect(report).toEqual(calibrate(study, records));
    expect(report.substitution!.criteria.Q1.verdict).toBe(expected);
    expect(report.substitution!.criteria.Q1.lower_quantile).toBe(name === 'pass' ? 0 : name === 'fail' ? -1 : null);
    expect(report.substitution!.criteria.Q1).toMatchObject({ item_count: name === 'insufficient' ? 0 : 12,
      panel_label_count: name === 'insufficient' ? 0 : 36, panel_min: name === 'insufficient' ? 0 : 2,
      panel_max: name === 'insufficient' ? 0 : 4 });
    expect(report.substitution!.criteria.Q2).toMatchObject({ verdict: 'insufficient evidence', tolerance: null });
    expect(calibrationMarkdown(report)).toContain('relative to the observed pool; not ground truth');
    expect(calibrationMarkdown(report)).toContain(`Q1: ${expected}; lower quantile:`);
    expect(report.claim_gate.state).toBe('BLOCKED');
    validateEvalContract('CalibrationReport', report);
  });

  it('uses exact agreement, equal item weights and both levels of paired resampling', () => {
    expect(panelDifference('MET', ['MET', 'UNMET'])).toBe(0.5);
    expect(panelDifference('MET', ['MET', 'MET', 'UNMET'])).toBeCloseTo(1 / 3);
    const study = sample();
    study.humans.forEach((human, index) => { if (index % 3 === 0) human.label = 'UNMET'; });
    const report = calibrate(study, records).substitution!;
    expect(report.criteria.Q1.estimate).toBeCloseTo(13 / 36);
    expect(report.criteria.Q1.lower_quantile).toBeCloseTo(-7 / 48);
    // A second fixed seed must change a nondegenerate sampling distribution.
    const changed = structuredClone(study); changed.substitution!.seed = 1; freeze(changed);
    expect(calibrate(changed, records).substitution!.criteria.Q1.lower_quantile).not.toEqual(report.criteria.Q1.lower_quantile);
    const reordered = structuredClone(study); reordered.humans.reverse();
    expect(calibrate(reordered, records).substitution).toEqual(report);
  });

  it('retains small-panel, abstention, missing and partial counts without using adjudications as truth', () => {
    const study = sample();
    study.votes[0] = { ...study.votes[0], status: 'partial', label: null };
    study.votes[1].label = 'CANNOT_ASSESS';
    study.humans.find(human => human.episode_id === study.votes[3].episode_id)!.label = 'CANNOT_ASSESS';
    const result = calibrate(study, records).substitution!.criteria.Q1;
    expect(result).toMatchObject({ missing_or_abstained_judge: 246, small_panels: 1, excluded_human_labels: 1, item_count: 9 });
    expect(result.verdict).toBe('supported');
    study.substitution!.min_items = 10; freeze(study);
    expect(calibrate(study, records).substitution!.criteria.Q1.verdict).toBe('insufficient evidence');
  });

  it('fails at the tolerance boundary and refuses absent labels', () => {
    const study = sample(); study.substitution!.tolerances.Q1 = 0; freeze(study);
    expect(calibrate(study, records).substitution!.criteria.Q1.verdict).toBe('not supported');
    study.humans = [];
    expect(calibrate(study, records).substitution!.criteria.Q1.lower_quantile).toBeNull();
  });

  it('rejects protocol drift, configuration pooling, duplicates and invalid declarations', () => {
    const study = sample();
    study.substitution!.seed++;
    expect(() => calibrate(study, records)).toThrow(/commitment/);
    freeze(study); study.substitution!.config_digest = digest('other'); freeze(study);
    expect(() => calibrate(study, records)).toThrow(/fixed evaluator/);
    study.substitution!.config_digest = study.evaluators[0].config_digest;
    study.substitution!.tolerances.unknown = 0.1; freeze(study);
    expect(() => calibrate(study, records)).toThrow(/Unknown substitution criterion/);
    for (const edit of [{ seed: -1 }, { seed: 4294967296 }, { resamples: 0 }, { alpha: 0.5 }, { min_panel: 1 },
      { min_items: 1 }, { tolerances: { Q1: -0.1 } }, { tolerances: {} }, { metric: 'accuracy' }, { extra: true }]) {
      expect(() => validateEvalContract('SubstitutionProtocol', { ...sample().substitution, ...edit })).toThrow();
    }
    const duplicate = sample(); duplicate.humans.push(duplicate.humans[0]);
    expect(() => calibrate(duplicate, records)).toThrow(/Duplicate human/);
    const drift = sample(); drift.votes[0].observed_model = 'one'; drift.votes[1].observed_model = 'two';
    expect(() => calibrate(drift, records)).toThrow(/observed judge identities/);
  });

  it('uses the completed retry once and excludes development labels from the substitution estimate', () => {
    const study = sample();
    const vote = study.votes[0];
    study.votes.unshift({ ...vote, execution_id: 'failed', status: 'provider-error', label: null });
    vote.retry_of = 'failed';
    const dev = makeBundles(records, study).find(bundle => bundle.split === 'dev')!;
    study.votes.push({ ...vote, episode_id: dev.id, bundle_digest: dev.digest, execution_id: 'dev', retry_of: null, label: 'UNMET' });
    for (const annotator of ['a', 'b']) study.humans.push({ ...study.humans[0], episode_id: dev.id, bundle_digest: dev.digest, annotator });
    const report = calibrate(study, records);
    expect(report.substitution!.criteria.Q1).toMatchObject({ item_count: 12, estimate: 0, lower_quantile: 0 });
    expect(report.raw_votes).toHaveLength(14);
    const broken = structuredClone(report); broken.substitution!.caveat = '';
    expect(() => validateEvalContract('CalibrationReport', broken)).toThrow();
  });

  it('accepts a predeclared empty collector study and exposes its fixed configuration in the plan', async () => {
    const study = structuredClone(template);
    const options = { study, records, evaluators: [{ id: 'fixed', transport: 'openrouter' as const,
      model: 'synthetic', max_tokens: 10, max_call_usd: 0.01 }], maxCalls: 0, maxUsd: 0, seed: 4557,
      tranche: 'heldout' as const, dryRun: true, runDir: 'unused-dry-run' };
    const plan = (await collectJudges(options)).plan;
    study.substitution = { ...sample().substitution!, config_digest: plan.evaluator_configurations[0].config_digest };
    freeze(study);
    expect((await collectJudges(options)).study.substitution).toEqual(study.substitution);
  });

  it('analyzes an archive through judge-collect without collection or archive writes', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'eval-substitution-'));
    try {
      const archived = JSON.stringify(sample());
      await writeFile(path.join(directory, 'study.json'), archived);
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      const program = new Command(); registerJudgeCollector(program);
      await program.parseAsync(['judge-collect', '--run-dir', directory, '--analyze-only'], { from: 'user' });
      expect(JSON.parse(output.mock.calls[0][0]).substitution.criteria.Q1.verdict).toBe('supported');
      expect(await readFile(path.join(directory, 'study.json'), 'utf8')).toBe(archived);
      output.mockClear();
      await program.parseAsync(['judge-collect', '--run-dir', directory, '--analyze-only', '--format', 'markdown'], { from: 'user' });
      expect(output.mock.calls[0][0]).toContain('Q1: supported');
      await expect(program.parseAsync(['judge-collect', '--run-dir', directory, '--analyze-only', '--study', 'ignored'], { from: 'user' })).rejects.toThrow(/cannot combine/);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
