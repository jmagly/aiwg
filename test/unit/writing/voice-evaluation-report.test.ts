import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluationHash, parseEvaluationManifest } from '../../../src/writing/voice-evaluation.js';
import { writingHandler } from '../../../src/cli/handlers/writing.js';
import { analyzeVoiceEvaluation } from '../../../src/writing/voice-evaluation-report.js';
import { evaluationStudySchema, evaluationCalibrationSchema } from '../../../src/writing/voice-evaluation-records.js';
const load = (name: string) => JSON.parse(readFileSync(`test/fixtures/writing/evaluation-${name}.v1.json`, 'utf8'));
const require = createRequire(import.meta.url);
const Ajv = require('ajv/dist/2020.js').default;
const ajv = new Ajv({ strict: true }); require('ajv-formats')(ajv);
for (const name of readdirSync('schemas/writing')) ajv.addSchema(JSON.parse(readFileSync(`schemas/writing/${name}`, 'utf8')));
const validate = (name: string, value: unknown) => ajv.getSchema(`https://aiwg.io/schemas/writing/voice-evaluation-${name}.v1.schema.json`)(value);
const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
describe('versioned evaluation records and read-only writing CLI', () => {
  it('validates positive records and rejects negative fixtures and unknown fields through both schema layers', () => {
    for (const name of ['manifest', 'preregistration', 'stimulus', 'blind', 'result', 'report']) {
      expect(validate(name, load(name))).toBe(true); expect(validate(name, load('invalid'))).toBe(false);
    }
    for (const [name, schema] of [['study', evaluationStudySchema], ['calibration', evaluationCalibrationSchema]] as const) {
      const value = load(name);
      expect(validate(name, value)).toBe(true); expect(schema.safeParse(value).success).toBe(true);
      expect(validate(name, load('invalid'))).toBe(false); expect(schema.safeParse(load('invalid')).success).toBe(false);
      expect(validate(name, { ...value, certification: true })).toBe(false); expect(schema.safeParse({ ...value, certification: true }).success).toBe(false);
    }
  });
  it('reports design, optional selector evidence, controls, diversity and calibration as advisory', () => {
    const result = analyzeVoiceEvaluation(load('study'), load('calibration'));
    expect(result).toMatchObject({ status: 'advisory', design: { designComplete: true, qualityVerdict: 'not-established' }, selectorAblations: { complete: false }, publicationGate: false });
    expect(result.calibration?.status).toBe('advisory');
    expect(validate('report', result)).toBe(true); expect(validate('result', result.calibration)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('Our tomatoes');
  });
  it('rejects two declared generation families that alias one provider snapshot', () => {
    const study=load('study');
    study.manifest.models.find((m:any)=>m.id==='family-b').snapshot=study.manifest.models.find((m:any)=>m.id==='family-a').snapshot;
    expect(()=>{
      study.preregistration.manifestSha256=evaluationHash(JSON.stringify(parseEvaluationManifest(study.manifest)));
      analyzeVoiceEvaluation(study);
    }).toThrow('family');
  });
  it('accounts for missing assigned human dimensions in the versioned report', () => {
    const study = load('study'); const stimulus=study.stimuli[0];
    const base={stimulusId:stimulus.id,judgeId:'reader-0',role:'reader',dimension:'factual-fidelity'};
    study.assignments=[base,{...base,judgeId:'reader-1'}];
    study.ratings=[{...base,authorId:stimulus.authorId,value:4,tie:false}];
    const report=analyzeVoiceEvaluation(study);
    expect(report.humanSummaries.find(r=>r.role==='reader'&&r.dimension==='factual-fidelity')).toMatchObject({observed:1,missing:1,mean:4,judgeKind:'human'});
    expect(report.humanStrata.find(r=>r.axis==='genre')).toMatchObject({authors:1,missing:1,interval:null});
    expect(validate('report',report)).toBe(true);
  });
  it('checks all four selectors, multiple counts, development authors and frozen equal budget limits', () => {
    const study = load('study');
    study.selectorAblations = [1, 2].flatMap(sampleCount => ['random','style-varied','length-matched','topic-matched'].map(strategy => ({ authorId: 'developer', strategy, sampleCount, selectorPoliciesSha256: study.preregistration.selectorPoliciesSha256, budget: { ...study.preregistration.budget, used: 500 } })));
    expect(analyzeVoiceEvaluation(study).selectorAblations.complete).toBe(true);
    study.selectorAblations.pop(); expect(analyzeVoiceEvaluation(study).selectorAblations.complete).toBe(false);
    study.selectorAblations[0].authorId = 'author-a'; expect(() => analyzeVoiceEvaluation(study)).toThrow('development');
    study.selectorAblations[0].authorId = 'developer'; study.selectorAblations[0].budget.limit++;
    expect(() => analyzeVoiceEvaluation(study)).toThrow('budget');
  });
  it('runs headless, writes nothing, supports JSON/dry-run and has documented help', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'voice-evaluation-')); directories.push(dir);
    await writeFile(path.join(dir, 'study.json'), JSON.stringify(load('study')));
    await writeFile(path.join(dir, 'calibration.json'), JSON.stringify(load('calibration')));
    const before = await readdir(dir);
    const ctx = { cwd: dir, frameworkRoot: process.cwd(), args: ['evaluate', '--input', 'study.json', '--calibration', 'calibration.json', '--json'], rawArgs: [] };
    const result = await writingHandler.execute(ctx);
    expect(result.exitCode).toBe(0); expect(JSON.parse(result.message!)).toMatchObject({ status: 'advisory', publicationGate: false });
    expect((await writingHandler.execute({ ...ctx, dryRun: true })).message).toBe(result.message);
    expect(await readdir(dir)).toEqual(before);
    expect((await writingHandler.help!(ctx)).message).toContain('evaluate --input');
    expect((await writingHandler.execute({ ...ctx, args: ctx.args.filter(a => a !== '--json') })).message).toContain('advisory');
    expect(await readFile(path.join(dir, 'study.json'), 'utf8')).toBe(JSON.stringify(load('study')));
  });
  it('rejects ambiguous or unsupported flags and preserves private text in failures', async () => {
    for (const args of [ ['evaluate'], ['evaluate','--input'], ['evaluate','--cross'], ['evaluate','--input','a','--input','b'], ['evaluate','--input','a','--fail-on','diversity'], ['evaluate','--json','--json'] ]) {
      const result = await writingHandler.execute({ cwd: os.tmpdir(), frameworkRoot: process.cwd(), args, rawArgs: [] });
      expect(result.exitCode).toBe(1); expect(result.message).not.toContain('Our tomatoes');
    }
  });
});
