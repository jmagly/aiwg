import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluationHash, parseEvaluationManifest, type EvaluationStimulus } from '../../../src/writing/voice-evaluation.js';
import { auditEvaluationControls, measureEvaluationControls, measureVoiceDiversity, voiceStyleDistance } from '../../../src/writing/voice-evaluation-metrics.js';
const fixture = () => JSON.parse(readFileSync('test/fixtures/writing/evaluation-study.v1.json', 'utf8'));
describe('deterministic voice research metrics', () => {
  it('distinguishes identical surface style from an altered sentence pattern without judging origin', () => {
    expect(voiceStyleDistance('A quiet morning.', 'A quiet morning.')).toBe(0);
    expect(voiceStyleDistance('A quiet morning.', 'Wait! Why? Go now.')).toBeGreaterThan(0);
    expect(voiceStyleDistance('', '...')).toBeNull();
    expect(voiceStyleDistance('We write plainly.', 'Why?')).toBe(voiceStyleDistance('Why?', 'We write plainly.'));
  });
  it('exposes synthetic topic-following control scores, incomplete controls and invalid observations', () => {
    const { manifest } = fixture();
    const rows = manifest.controls.map((c: any) => ({ ...c, similarity: c.kind === 'same-author-different-topic' ? .1 : .9 }));
    expect(auditEvaluationControls(manifest, rows)).toMatchObject({ authorMinusTopic: -.8, topicLeakageSignal: true, missing: 0, publicationGate: false });
    expect(auditEvaluationControls(manifest, rows.slice(1))).toMatchObject({ authorMinusTopic: null, missing: 1, topicLeakageSignal: null });
    expect(() => auditEvaluationControls(manifest, [rows[0], rows[0]])).toThrow('Duplicate');
    expect(() => auditEvaluationControls(manifest, [{ ...rows[0], rightDocumentId: 'missing' }])).toThrow('control');
    expect(() => auditEvaluationControls(manifest, [{ ...rows[0], similarity: 2 }])).toThrow();
  });
  it('exposes actual lexical topic leakage without rejecting a nonduplicate negative control', () => {
    const { manifest } = fixture();
    for (const [id, text] of [['a-test', 'Orbit telescope planet star rocket launch space.'], ['b-test', 'Space rocket planet launch telescope orbit star.']]) {
      const document = manifest.documents.find((d: any) => d.id === id); document.text = text; document.sha256 = evaluationHash(text);
    }
    expect(measureEvaluationControls(manifest).find(r => r.metricVersion === 'word-jaccard-negative-control-v1')).toMatchObject({ topicLeakageSignal: true, authorMinusTopic: -1 });
  });
  it('computes preservation and matched between-author diversity with author clusters in every supplied stratum', () => {
    const { manifest, stimuli, bootstrap } = fixture();
    const result = measureVoiceDiversity(manifest, stimuli, bootstrap);
    expect(result.metricVersion).toBe('surface-style-v1');
    expect(result.authorshipCertification).toBe(false);
    const preservation = result.strata.find((s: any) => s.axis === 'modelFamily' && s.value === 'family-a' && s.dimension === 'within-author-preservation');
    expect(preservation).toMatchObject({ estimate: 1, authors: 2, method: 'author-cluster-percentile' });
    const sameness = result.strata.find((s: any) => s.axis === 'modelFamily' && s.value === 'family-b' && s.dimension === 'between-author-diversity');
    expect(sameness).toMatchObject({ estimate: 0, authors: 2 });
    for (const axis of ['genre', 'length', 'editingStrength', 'language', 'proficiency', 'modelFamily']) expect(result.strata.some((s: any) => s.axis === axis)).toBe(true);
    const oneAuthor = measureVoiceDiversity(manifest, stimuli.filter((s: EvaluationStimulus) => s.authorId === 'author-a'), bootstrap);
    expect(oneAuthor.strata.filter((s: any) => s.dimension === 'between-author-diversity').every((s: any) => s.estimate === null && s.interval === null)).toBe(true);
  });
  it('does not compare different topics, conditions, genres, lengths, editing strength or voluntary strata', () => {
    const { manifest, stimuli, bootstrap } = fixture();
    const base = [stimuli[0], stimuli.find((s: EvaluationStimulus) => s.authorId === 'author-b')];
    for (const field of ['genre', 'lengthBand', 'editingStrength', 'conditionId']) {
      const altered = structuredClone(base); altered[1][field] = field === 'conditionId' ? 'r1v1e0' : 'different';
      const result = measureVoiceDiversity(manifest, altered, bootstrap);
      expect(result.strata.filter((s: any) => s.dimension === 'between-author-diversity').every((s: any) => s.estimate === null)).toBe(true);
    }
    const m = structuredClone(manifest); m.documents.find((d: any) => d.id === 'b-test').topic = 'other'; m.controls = m.controls.slice(0, 1);
    expect(measureVoiceDiversity(m, base, bootstrap).strata.filter((s: any) => s.dimension === 'between-author-diversity').every((s: any) => s.estimate === null)).toBe(true);
    manifest.voluntaryStrata.pop();
    expect(measureVoiceDiversity(manifest, base, bootstrap).strata.find((s: any) => s.axis === 'language' && s.value === 'not-supplied')).toBeDefined();
  });
  it('reuses split contamination and output integrity checks before metric computation', () => {
    const { manifest, stimuli, bootstrap } = fixture();
    expect(parseEvaluationManifest(manifest).documents.length).toBe(5);
    expect(() => measureVoiceDiversity(manifest, [{ ...stimuli[0], sha256: '0'.repeat(64) }], bootstrap)).toThrow('hash');
    manifest.developmentAuthorIds.push('author-a');
    expect(() => measureVoiceDiversity(manifest, stimuli, bootstrap)).toThrow('overlap');
  });
});
