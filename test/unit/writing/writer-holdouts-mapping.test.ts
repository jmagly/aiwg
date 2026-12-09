import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { afterEach, describe, expect, it } from 'vitest';
import { parseWriterProfile, compileWriterProfile, exportWriterProfile, revokeWriterSample } from '../../../src/writing/writer-profile.js';
import { WriterProfileStore } from '../../../src/writing/writer-profile-store.js';
import { mapWriterProfileToVoice, recoverMappedWriterSettings } from '../../../src/writing/writer-voice-mapping.js';
import { createExemplarStore, runExemplarAblation, selectExemplars } from '../../../src/writing/exemplar-selection.js';
import { writerProfileHandler } from '../../../src/cli/handlers/writer-profile.js';
import { parseEvaluationManifest } from '../../../src/writing/voice-evaluation.js';

const fixture = JSON.parse(readFileSync('test/fixtures/writing/writer-mapping.v1.json', 'utf8'));
const setup = () => parseWriterProfile(structuredClone(fixture.writer));
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(p => rm(p, { recursive: true, force: true }))); });
async function storeSetup() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'writer-holdout-')); roots.push(cwd);
  const store = new WriterProfileStore({ cwd }); const profile = await store.save(setup(), 0);
  return { cwd, store, profile };
}
const partition = { version: '1', purpose: 'development' as const, developmentAuthorIds: ['synthetic-author'], finalAuthorIds: [], holdouts: [], nearDuplicateThreshold: 0.8, duplicateMetric: 'normalized-word-trigram-jaccard-v1' as const };

describe('reserved writer holdouts and numeric voice mapping', () => {
  it('validates positive and negative schema fixtures as well as runtime cross references', () => {
    const ajv = new Ajv({ strict: false }); addFormats(ajv);
    const validate = ajv.compile(JSON.parse(readFileSync('agentic/code/addons/voice-framework/schemas/writer-profile.v1.schema.json', 'utf8')));
    expect(validate(fixture.writer), JSON.stringify(validate.errors)).toBe(true);
    for (const change of fixture.invalidCases) {
      const p = structuredClone(fixture.writer); Object.assign(p.samples[1], change.samplePatch);
      expect(() => parseWriterProfile(p), change.name).toThrow('Invalid writer profile');
    }
    for (const mutation of [(p: typeof fixture.writer) => { p.samples[1].partition = 'training'; }, (p: typeof fixture.writer) => { delete p.samples[1].topic; }, (p: typeof fixture.writer) => { p.preferences[0].statement.sha256 = 'bad'; }]) {
      const p = structuredClone(fixture.writer); mutation(p); expect(validate(p)).toBe(false); expect(() => parseWriterProfile(p)).toThrow();
    }
    expect(validate({ ...fixture.writer, schemaVersion: 2 })).toBe(false);
  });
  it('keeps stated preferences and measured traits independently evidence linked', () => {
    const p = setup();
    expect(p.preferences.find(v => v.origin === 'explicit')?.statement).toEqual(fixture.writer.preferences[0].statement);
    expect(p.preferences.find(v => v.origin === 'inferred')?.evidence[0].sampleId).toBe('dev');
    const bad = setup(); bad.preferences[1].statement = fixture.writer.preferences[0].statement;
    expect(() => parseWriterProfile(bad)).toThrow();
    const leaked = setup(); leaked.preferences[1].evidence = [{ sampleId: 'held', start: 0, end: 4 }];
    expect(() => compileWriterProfile(leaked)).toThrow();
    const counter = setup(); counter.counterexamples = [{ sampleId: 'held', start: 0, end: 4 }];
    expect(() => parseWriterProfile(counter)).toThrow();
  });
  it('refuses relabeling, removing enrollment records, changing topic or reusing held hashes under a new ID', async () => {
    const { store, profile } = await storeSetup();
    for (const mutate of [
      (p: typeof profile) => { p.holdoutGroups = []; p.samples = p.samples.filter(s => s.id !== 'held'); },
      (p: typeof profile) => { p.holdoutGroups![0].enrolledAt = '2026-12-09T12:00:00Z'; },
      (p: typeof profile) => { p.holdoutGroups![0].samples[0].sha256 = sha('replacement'); p.samples[1].text = 'replacement'; p.samples[1].sha256 = sha('replacement'); },
      (p: typeof profile) => { p.samples[1].partition = 'development'; delete p.samples[1].holdoutGroup; },
      (p: typeof profile) => { p.samples.push({ ...p.samples[1], id: 'alias', partition: 'development', holdoutGroup: undefined }); },
    ]) { const p = structuredClone(profile); mutate(p); await expect(store.save(p, 1)).rejects.toThrow(); }
    expect((await store.read(profile.id)).revision).toBe(1);
    const removed = { ...profile, samples: profile.samples.slice(0, 1) };
    await store.save(removed, 1);
    const readd = await store.read(profile.id); readd.samples.push({ ...profile.samples[1], id: 'readd', partition: 'development', holdoutGroup: undefined, topic: 'other' });
    await expect(store.save(readd, 2)).rejects.toThrow();
  });
  it('restores reservation-only private backups without permitting development reuse', async () => {
    const { cwd, store, profile } = await storeSetup();
    const trimmed = await store.save({ ...profile, samples: profile.samples.slice(0, 1) }, 1);
    const restoredStore = new WriterProfileStore({ cwd: path.join(cwd, 'restored') });
    const restored = await restoredStore.save(exportWriterProfile(trimmed, 'private'), 0);
    expect(restored.holdoutGroups).toEqual(profile.holdoutGroups);
    const alias = { ...profile.samples[1], id: 'alias', topic: 'other', partition: 'development' as const, holdoutGroup: undefined };
    await expect(restoredStore.save({ ...restored, samples: [...restored.samples, alias] }, 1)).rejects.toThrow();
  });
  it('enrolls fresh topic groups only; refuses converting previously used development samples', async () => {
    const { store, profile } = await storeSetup();
    const p = structuredClone(profile); p.samples[0].partition = 'holdout'; p.samples[0].holdoutGroup = 'late'; p.preferences = [];
    p.holdoutGroups!.push({ id: 'late', topic: 'operations', enrolledAt: '2026-12-09T12:00:00Z', samples: [{ sampleId: 'dev', sha256: p.samples[0].sha256 }] });
    await expect(store.save(p, 1)).rejects.toThrow();
    const fresh = structuredClone(profile); const s = { ...profile.samples[1], id: 'fresh', topic: 'astronomy', holdoutGroup: 'fresh', text: 'A newly reserved subject.', sha256: sha('A newly reserved subject.') };
    fresh.samples.push(s); fresh.holdoutGroups!.push({ id: 'fresh', topic: 'astronomy', enrolledAt: '2026-12-09T12:00:00Z', samples: [{ sampleId: s.id, sha256: s.sha256 }] });
    expect((await store.save(fresh, 1)).holdoutGroups).toHaveLength(2);
  });
  it('keeps reserved samples out of development selection and every selector tuning policy without a caller holdout manifest', () => {
    const p = setup(); const descriptors = p.samples.map(s => ({ sampleId: s.id, profileId: p.id, genre: 'article', topicTags: [], styleTags: [] }));
    const store = createExemplarStore(p, descriptors, partition);
    expect(store.descriptors.map(d => d.sampleId)).toEqual(['dev']);
    expect(store.enrollmentExclusions).toContainEqual({ sampleId: 'held', reason: 'holdout' });
    expect(selectExemplars(p, store, { strategy: 'random', seed: 'v1', maxSamples: 2, budget: 10000 }).examples.map(s => s.sampleId)).toEqual(['dev']);
    for (const row of runExemplarAblation(p, store, { seed: 'v1', sampleCounts: [1, 2], budget: 10000, target: { length: 20, topicTags: [] } })) expect(row.selections.some(s => s.sampleId === 'held')).toBe(false);
  });
  it('guards evaluation manifests against reserved profile IDs, hashes and topics', () => {
    const p = setup(); const base = { schemaVersion: 1, id: 'evaluation', developmentAuthorIds: [p.id], finalAuthorIds: [], duplicatePolicy: { metric: 'normalized-word-trigram-jaccard-v1', threshold: 0.8, justification: 'Synthetic' }, controls: [], models: [], extractionModelIds: [], judges: [], voluntaryStrata: [] };
    const document = { id: 'new-id', authorId: p.id, split: 'development', topic: 'different', text: p.samples[1].text!, sha256: p.samples[1].sha256 };
    expect(() => parseEvaluationManifest({ ...base, documents: [document] }, { writerProfiles: [p] })).toThrow('holdout');
    expect(() => parseEvaluationManifest({ ...base, documents: [{ ...document, text: 'Other words.', sha256: sha('Other words.'), topic: 'GARDENING' }] }, { writerProfiles: [p] })).toThrow('holdout');
    expect(parseEvaluationManifest({ ...base, documents: [{ ...document, text: p.samples[0].text!, sha256: p.samples[0].sha256 }] }, { writerProfiles: [p] }).documents).toHaveLength(1);
  });
  it('round-trips only mapped expression settings and produces a schema-valid voice-apply profile', () => {
    const mapped = mapWriterProfileToVoice(setup()); expect(mapped.profile).toEqual(fixture.voice);
    expect(recoverMappedWriterSettings(mapped.profile)).toEqual(fixture.recoveredSettings);
    const ajv = new Ajv({ strict: false }); addFormats(ajv);
    ajv.addSchema(JSON.parse(readFileSync('agentic/code/addons/voice-framework/schemas/voice-profile.schema.json', 'utf8')));
    const validate = ajv.compile(JSON.parse(readFileSync('agentic/code/addons/voice-framework/schemas/writer-voice-mapping.v1.schema.json', 'utf8')));
    expect(validate(mapped.profile)).toBe(true);
    expect(validate({ ...mapped.profile, metadata: { ...mapped.profile.metadata, writerMappingVersion: '2.0.0' } })).toBe(false);
    expect(mapped.unmappedFields).toContain('samples'); expect(mapped.unmappedFields).toContain('preferences.evidence');
    expect(JSON.stringify(mapped.profile)).not.toContain('author-review');
    const p = setup(); p.overrides = [{ key: 'warmth', action: 'set', value: 'reserved' }];
    expect(mapWriterProfileToVoice(p).profile.tone.warmth).toBe(0.25);
    expect(() => recoverMappedWriterSettings({ ...mapped.profile, metadata: { writerMappingVersion: '2.0.0' } })).toThrow();
  });
  it('uses the same task/conflict/low-confidence/override resolution as the existing compiler', () => {
    const p = setup(); p.preferences = [p.preferences[1]]; p.preferences[0].confidence = 'low';
    expect(mapWriterProfileToVoice(p).fallback).toBe(true);
    expect(recoverMappedWriterSettings(mapWriterProfileToVoice(p).profile)).toEqual({});
    p.preferences[0].confidence = 'high'; p.preferences[0].task = 'email';
    expect(mapWriterProfileToVoice(p).fallback).toBe(true);
    expect(recoverMappedWriterSettings(mapWriterProfileToVoice(p, { task: 'email' }).profile)).toEqual({ sentenceLength: 'short' });
  });
  it('round-trips all mapped categories without assigning evidence confidence to tone', () => {
    const cases = { lexicalChoice: ['familiar', 'contextual', 'technical'], directness: ['gentle', 'neutral', 'direct'], sentenceLength: ['short', 'varied', 'long'], rhetoric: ['plain', 'contextual', 'illustrative'], warmth: ['reserved', 'neutral', 'warm'] } as const;
    for (const key of Object.keys(cases) as Array<keyof typeof cases>) for (const value of cases[key]) {
      const p = setup(); p.preferences = [{ id: 'author-choice', key, value, origin: 'explicit', confidence: 'low', evidence: [], status: 'accepted' }];
      const mapped = mapWriterProfileToVoice(p); expect(recoverMappedWriterSettings(mapped.profile)).toEqual({ [key]: value });
      p.preferences[0].confidence = 'high'; expect(mapWriterProfileToVoice(p).profile).toEqual(mapped.profile);
    }
    const p = setup(); p.id = 'author.with.dots-' + 'x'.repeat(60);
    expect(mapWriterProfileToVoice(p).profile.name.length).toBeLessThanOrEqual(64);
    const voice = mapWriterProfileToVoice(setup()).profile; voice.tone.warmth = 0.6;
    expect(() => recoverMappedWriterSettings(voice)).toThrow();
  });
  it('redacts statement links and topic metadata on shared exports and retains holdout reservations through revocation', () => {
    const p = setup(); const shared = exportWriterProfile(p);
    expect(JSON.stringify(shared)).not.toContain('author-review'); expect(JSON.stringify(shared)).not.toContain('gardening');
    p.samples[1].sensitivity = 'public'; p.samples[1].rights.shareText = true; p.metadataSharingApproved = true;
    expect(exportWriterProfile(p).samples[1].text).toBeUndefined();
    expect(parseWriterProfile(shared)).toEqual(shared);
    const revoked = revokeWriterSample(p, 'held'); expect(revoked.holdoutGroups).toEqual(p.holdoutGroups); expect(revoked.samples[1].text).toBeUndefined();
  });
  it('loads numeric JSON through the existing voice-apply loader without PyYAML', async () => {
    const { cwd } = await storeSetup();
    const home = path.join(cwd, 'home'); const voices = path.join(cwd, '.aiwg', 'voices');
    await mkdir(home); await mkdir(voices, { recursive: true });
    await writeFile(path.join(voices, fixture.voice.name + '.json'), JSON.stringify(fixture.voice));
    const loader = path.resolve('agentic/code/addons/voice-framework/skills/voice-apply/scripts/voice_loader.py');
    const loaded = JSON.parse(execFileSync('python3', ['-I', '-S', loader, '--profile', fixture.voice.name, '--format', 'json'], { cwd, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 30_000 }));
    expect(loaded.tone).toEqual(fixture.voice.tone); expect(loaded.structure).toEqual(fixture.voice.structure);
    const list = JSON.parse(execFileSync('python3', ['-I', '-S', loader, '--list', '--format', 'json'], { cwd, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 30_000 }));
    expect(list.some((p: { name: string }) => p.name === fixture.voice.name)).toBe(true);
  });
  it('exports numeric voices headlessly without overwriting or echoing source data; validates format flags', async () => {
    const { cwd, profile } = await storeSetup();
    const run = (args: string[]) => writerProfileHandler.execute({ cwd, frameworkRoot: cwd, args, rawArgs: ['writer-profile', ...args] });
    const output = path.join(cwd, 'voice.json'); const args = ['compile', profile.id, '--format', 'voice-profile', '--output', output];
    const result = await run(args); expect(result.exitCode).toBe(0); expect(result.message).not.toContain('author-review');
    expect(JSON.parse(await readFile(output, 'utf8'))).toEqual(fixture.voice);
    expect((await run(args)).exitCode).toBe(1);
    for (const bad of [['compile', profile.id, '--format', 'unknown', '--output', path.join(cwd, 'bad')], ['inspect', profile.id, '--format', 'voice-profile'], ['compile', profile.id, '--format'], [...args, '--format', 'voice-profile']]) expect((await run(bad)).exitCode).toBe(1);
    expect((await writerProfileHandler.help!({} as never)).message).toContain('--format output-mode|voice-profile');
  });
});
