import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import { analyzeBatchSameness } from '../../../src/writing/batch-sameness.js';
import { diagnoseWritingBatch } from '../../../src/writing/contextual-diagnostics.js';
import { scanCampaignPatterns } from '../../../src/writing/campaign-patterns.js';
import { tagNarrativeArc, summarizeArcs } from '../../../src/writing/arc-tagging.js';

const fixture = (name: string) => JSON.parse(readFileSync(`test/fixtures/writing/batch-sameness/${name}.json`, 'utf8'));
const docs = (name: string) => (fixture(name) as string[]).map((content, i) => ({ id: `doc-${i}`, content }));
const validate = new Ajv2020({ strict: true }).compile(JSON.parse(readFileSync('schemas/writing/batch-sameness.v1.schema.json', 'utf8')));
const marker = '<!-- voice:allow-repeat -->';
const notice = 'The repair is available to every existing project now.';

describe('length-controlled advisory batch sameness', () => {
  it('holds scores stable when only one document is padded and when all are padded', () => {
    const short = analyzeBatchSameness(docs('same'));
    expect(short.summary.flagged).toBe(true);
    expect(short.summary.pairs).toBe(3);
    expect(analyzeBatchSameness(docs('padded')).summary).toEqual(short.summary);
    const mixed = docs('same'); mixed[0] = docs('padded')[0];
    expect(analyzeBatchSameness(mixed)).toEqual(short);
    expect(validate(short), JSON.stringify(validate.errors)).toBe(true);
  });
  it('does not flag diverse or insufficient pools and averages over pairs', () => {
    expect(analyzeBatchSameness(docs('clean')).summary.flagged).toBe(false);
    const small = analyzeBatchSameness([{ id: 'short', content: 'A short update.' }]);
    expect(small.summary).toMatchObject({ score: null, pairs: 0, flagged: false });
    expect(analyzeBatchSameness(docs('same').slice(0, 2)).summary.flagged).toBe(false);
    const repeatedPool = [...docs('same'), ...docs('same').map(d => ({ ...d, id: d.id + '-copy' }))];
    // Exact copies add similar pairs, but document count cannot inflate scores beyond one.
    expect(analyzeBatchSameness(repeatedPool).summary.score).toBeLessThanOrEqual(1);
    const identical = [0, 1, 2, 3, 4].map(i => ({ id: String(i), content: docs('same')[0].content }));
    expect(analyzeBatchSameness(identical).summary.score).toBe(analyzeBatchSameness(identical.slice(0, 3)).summary.score);
    expect(analyzeBatchSameness([...docs('same')].reverse())).toEqual(analyzeBatchSameness(docs('same')));
    expect(() => analyzeBatchSameness([docs('same')[0], docs('same')[0]])).toThrow('Duplicate');
    expect(() => analyzeBatchSameness(Array.from({ length: 201 }, (_, i) => ({ id: String(i), content: '' })))).toThrow('Campaign exceeds');
  });
  it('honours one distinct declared physical line across documents and reports extras', () => {
    const batch = ['a', 'b', 'c'].map(id => ({ id, content: `${marker}\n\n${notice} A second sentence on the same declared line.\n\nUnique ${id} ending.` }));
    expect([...scanCampaignPatterns(batch).values()].flat()).toEqual([]);
    for (const own of diagnoseWritingBatch(batch, { cross: true }).values()) expect(own.diagnostics.filter(f => f.ruleId.startsWith('repetition:') || f.scope === 'cross')).toEqual([]);
    expect(analyzeBatchSameness(batch).documents.every(d => d.declaredRepeatLines[0] === 3)).toBe(true);
    const extra = 'Another required line repeats across this entire batch today.';
    batch.forEach(d => { d.content += `\n\n${marker}\n${extra}`; });
    const findings = scanCampaignPatterns(batch);
    for (const own of findings.values()) {
      expect(own.some(f => f.ruleId === 'allow-repeat-extra')).toBe(true);
      expect(own.some(f => f.ruleId === 'repeated-sentence')).toBe(true);
    }
    expect(scanCampaignPatterns(batch).get('a')).toEqual(scanCampaignPatterns([...batch].reverse()).get('a'));
    const unmarked = batch.map(d => ({ ...d, content: d.content.replaceAll(marker, '') }));
    expect(scanCampaignPatterns(unmarked).get('a')!.some(f => f.ruleId === 'repeated-sentence')).toBe(true);
  });
  it('limits the exemption to its physical line when prose wraps without punctuation', () => {
    const batch = ['a', 'b', 'c'].map(id => ({ id, content: `${marker}\nA required notice without punctuation\nAnother shared sentence repeats beyond the declared physical line today.` }));
    for (const own of scanCampaignPatterns(batch).values()) expect(own.some(f => f.ruleId === 'repeated-sentence')).toBe(true);
  });
  it('ignores marker examples inside code, frontmatter, and comments', () => {
    for (const wrapper of [(s: string) => `\`\`\`md\n${s}\n\`\`\``, (s: string) => `---\n${s}\n---`, (s: string) => `<!--\n${s}\n-->`]) {
      const batch = ['a', 'b', 'c'].map(id => ({ id, content: `${wrapper(marker)}\n${notice}` }));
      expect(analyzeBatchSameness(batch).documents.every(d => d.declaredRepeatLines.length === 0)).toBe(true);
      expect(scanCampaignPatterns(batch).get('a')!.some(f => f.ruleId === 'repeated-sentence')).toBe(true);
    }
  });
  it('rejects invalid schema fixtures and extra properties', () => {
    const good = fixture('report-valid');
    expect(validate(good), JSON.stringify(validate.errors)).toBe(true);
    expect(validate(fixture('report-invalid'))).toBe(false);
    expect(validate({ ...good, gate: true })).toBe(false);
  });
});

describe('opt-in heuristic narrative arcs', () => {
  it.each(fixture('arcs') as Array<{ type: string; content: string }>)('tags $type with located setback evidence', ({ type, content }) => {
    const tag = tagNarrativeArc({ id: type, content });
    expect(tag.type).toBe(type);
    expect(tag.method).toBe('lexical-heuristic');
    expect(tag.setbackPosition).toBeGreaterThanOrEqual(0);
    expect(tag.setbackPosition).toBeLessThanOrEqual(1);
    const expected: Record<string, number> = { 'rags-to-riches': 0, tragedy: 0.5, 'man-in-a-hole': 0.25, icarus: 0, cinderella: 0, oedipus: 1 / 3 };
    expect(tag.setbackPosition).toBe(expected[type]);
  });
  it('flags only a skewed eligible pool, leaves unknowns out of the denominator', () => {
    const narrative = fixture('arcs') as Array<{ type: string; content: string }>;
    const balanced = narrative.map(d => tagNarrativeArc({ id: d.type, content: d.content }));
    expect(summarizeArcs(balanced).flagged).toBe(false);
    const skewed = [0, 1, 2].map(i => tagNarrativeArc({ id: String(i), content: narrative[2].content }));
    const unknown = tagNarrativeArc({ id: 'manual', content: 'The command accepts a directory. It prints a report. Files remain untouched.' });
    expect(unknown).toMatchObject({ type: 'unknown', setbackPosition: null });
    expect(summarizeArcs([...skewed, unknown])).toMatchObject({ flagged: true, taggedDocuments: 3, dominantArc: 'man-in-a-hole', dominantShare: 1 });
    expect(summarizeArcs(skewed.slice(0, 2)).flagged).toBe(false);
    expect(summarizeArcs([...skewed.slice(0, 2), balanced[0]]).flagged).toBe(false);
    expect(summarizeArcs([...skewed, balanced[0]])).toMatchObject({ flagged: true, dominantShare: 0.75 });
    expect(analyzeBatchSameness(docs('same')).arcSummary).toBeNull();
    const tagged = analyzeBatchSameness(narrative.map(d => ({ id: d.type, content: d.content })), { arcs: true });
    expect(tagged.documents.every(d => d.arcTag !== null)).toBe(true);
    expect(validate(tagged), JSON.stringify(validate.errors)).toBe(true);
  });
});
