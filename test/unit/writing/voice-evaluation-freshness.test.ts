import { readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeVoiceEvaluation } from '../../../src/writing/voice-evaluation-report.js';
import { evaluationSnapshotSchema, evaluationCurrentSchema, assessEvaluationFreshness } from '../../../src/writing/voice-evaluation-freshness.js';
import { evaluationHash } from '../../../src/writing/voice-evaluation.js';
import { writingHandler } from '../../../src/cli/handlers/writing.js';
const load = (name: string) => JSON.parse(readFileSync(`test/fixtures/writing/evaluation-${name}.v1.json`, 'utf8'));
const require = createRequire(import.meta.url);
const ajv = new (require('ajv/dist/2020.js').default)({ strict: true }); require('ajv-formats')(ajv);
for (const name of readdirSync('schemas/writing')) ajv.addSchema(JSON.parse(readFileSync(`schemas/writing/${name}`, 'utf8')));
const valid = (name: string, data: unknown) => ajv.getSchema(`https://aiwg.io/schemas/writing/voice-evaluation-${name}.v1.schema.json`)(data);
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
function study() { return { ...load('study'), snapshots: [load('snapshot')] }; }
describe('slice-specific evaluation re-evaluation trigger', () => {
  it('validates closed positive and negative snapshot/current contracts in both schema layers', () => {
    for (const [name, schema] of [['snapshot', evaluationSnapshotSchema], ['current', evaluationCurrentSchema]] as const) {
      expect(valid(name, load(name))).toBe(true); expect(schema.safeParse(load(name)).success).toBe(true);
      expect(valid(name, { ...load(name), qualified: true })).toBe(false);
      expect(schema.safeParse({ ...load(name), qualified: true }).success).toBe(false);
    }
    expect(valid('snapshot', load('snapshot-invalid'))).toBe(false);
    expect(evaluationSnapshotSchema.safeParse(load('snapshot-invalid')).success).toBe(false);
    expect(valid('study', study())).toBe(true);
  });
  it('marks each affected slice stale independently for model, profile or template changes', () => {
    const input = study(); const second = structuredClone(input.snapshots[0]);
    second.sliceId = 'email'; second.channel = 'email'; second.profile.id = 'other-writer';
    input.snapshots.push(second);
    const current = load('current'); current.profiles.push(second.profile);
    const fresh = assessEvaluationFreshness(input, current);
    expect(fresh.slices.map(s => s.stale)).toEqual([false, false]); expect(valid('freshness', fresh)).toBe(true);
    for (const kind of ['model', 'profile', 'template'] as const) {
      const changed = structuredClone(current); changed[`${kind}s`][0].sha256 = evaluationHash(`changed ${kind}`);
      const result = assessEvaluationFreshness(input, changed);
      expect(result.slices[0]).toMatchObject({ stale: true, reasons: [`${kind}-changed`] });
      expect(result.slices[1].stale).toBe(kind !== 'profile');
    }
    expect(analyzeVoiceEvaluation(input, undefined, current).reevaluation?.slices[0].stale).toBe(false);
    expect(valid('report', analyzeVoiceEvaluation(input, undefined, current))).toBe(true);
  });
  it('never treats missing current identities or legacy records as fresh qualification', () => {
    expect(assessEvaluationFreshness(study()).slices[0]).toMatchObject({ stale: true, reasons: ['current-not-supplied'] });
    expect(assessEvaluationFreshness(load('study'), load('current')).gaps).toEqual(['evaluation-snapshots-not-supplied']);
    const current = load('current'); current.templates = [];
    expect(assessEvaluationFreshness(study(), current).slices[0].reasons).toEqual(['template-missing']);
  });
  it('rejects ambiguous identities, unbound models, unknown authors/stimuli and mislabeled slices', () => {
    const current = load('current'); current.models.push(current.models[0]);
    expect(() => assessEvaluationFreshness(study(), current)).toThrow('Duplicate');
    const mutations = [
      (s: any) => s.snapshots.push(s.snapshots[0]),
      (s: any) => { s.snapshots[0].model.sha256 = evaluationHash('wrong model'); },
      (s: any) => { s.snapshots[0].authorId = 'unknown'; },
      (s: any) => { s.snapshots[0].stimulusIds = ['unknown']; },
      (s: any) => { s.snapshots[0].model.id = 'unknown'; },
      (s: any) => { s.snapshots[0].stimulusIds = [s.stimuli.find((x: any) => x.authorId === 'author-b').id]; },
    ];
    for (const mutate of mutations) { const input = study(); mutate(input); expect(() => assessEvaluationFreshness(input, load('current'))).toThrow(); }
  });
  it('runs --current headlessly and read-only, including dry-run, and keeps stale findings advisory', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'voice-freshness-')); roots.push(cwd);
    const input = study(); const current = load('current'); current.models[0].sha256 = evaluationHash('new snapshot');
    await writeFile(path.join(cwd, 'study.json'), JSON.stringify(input)); await writeFile(path.join(cwd, 'current.json'), JSON.stringify(current));
    const ctx = { cwd, frameworkRoot: process.cwd(), args: ['evaluate', '--input', 'study.json', '--current', 'current.json', '--json'], rawArgs: [] };
    const result = await writingHandler.execute(ctx); expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.message!).reevaluation.slices[0].reasons).toEqual(['model-changed']);
    expect((await writingHandler.execute({ ...ctx, dryRun: true })).message).toBe(result.message);
    expect((await writingHandler.help!(ctx)).message).toContain('--current');
    for (const args of [ctx.args.concat('--current', 'current.json'), ['evaluate', '--current'], ['evaluate', '--input', 'study.json', '--current', '--json']]) {
      expect((await writingHandler.execute({ ...ctx, args })).exitCode).toBe(1);
    }
  });
});
