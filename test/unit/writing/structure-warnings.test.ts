import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { diagnoseWriting, writingContentHash } from '../../../src/writing/contextual-diagnostics.js';

const fixture = (name: string) => readFileSync(`test/fixtures/writing/structure-warnings/${name}`, 'utf8');
const schema = JSON.parse(readFileSync('schemas/writing/structure-warning.v1.schema.json', 'utf8'));
const validate = new Ajv2020({ strict: true }).compile(schema);
const ids = ['deep-nesting', 'long-unsigned', 'paragraph-link-gap', 'answer-not-front-loaded'];
const warnings = (content: string, options = {}) => diagnoseWriting(content, { structure: true, ...options }).diagnostics.filter(d => ids.includes(d.ruleId));

describe('advisory structure warnings', () => {
  it.each([
    ['deep-nesting', 'nesting'], ['long-unsigned', 'signposts'],
    ['paragraph-link-gap', 'links'], ['answer-not-front-loaded', 'answer'],
  ])('has positive and negative fixtures for %s', (id, name) => {
    const content = fixture(`${name}-positive.md`);
    const findings = warnings(content);
    expect(findings.some(d => d.ruleId === id)).toBe(true);
    expect(warnings(fixture(`${name}-negative.md`)).some(d => d.ruleId === id)).toBe(false);
    for (const d of findings) {
      expect(content.slice(d.start, d.end)).toBe(d.text);
      expect(validate(d), JSON.stringify(validate.errors)).toBe(true);
      expect(d).toMatchObject({ authority: 'advisory', tier: 'watch', confidence: { kind: 'heuristic', calibrated: false } });
    }
  });

  it('labels answer inference as low confidence without asserting comprehension', () => {
    const result = diagnoseWriting(fixture('answer-positive.md'), { structure: true });
    expect(result.diagnostics.find(d => d.ruleId === 'answer-not-front-loaded')?.confidence).toMatchObject({ level: 'low' });
    expect(result.publicationGate).toBe(false);
    expect(result).not.toHaveProperty('score');
    expect(warnings('A brief answer.')).toEqual([]);
  });

  it('keeps structure opt-in and English-only', () => {
    const content = fixture('nesting-positive.md');
    expect(diagnoseWriting(content).diagnostics.some(d => ids.includes(d.ruleId))).toBe(false);
    expect(warnings(content, { language: 'fr' })).toEqual([]);
  });

  it('does not infer true clause depth from fewer than three markers or 25 words', () => {
    expect(warnings('The queue that waited because the lock stalled stopped.')).toEqual([]);
    expect(warnings('The queue waited while workers inspected every pending request and recorded the failed attempts before restarting all stalled jobs across the entire host fleet today.')).toEqual([]);
  });

  it.each(['# Details\n\n', 'Details\n=======\n\n', '1. Check the queue.\n2. Inspect workers.\n3. Record results.\n\n', 'Three changes follow.\n\n', 'First, inspect workers. Second, record results.\n\n'])('recognizes a signpost: %s', prefix => {
    expect(warnings(prefix + fixture('signposts-positive.md')).some(d => d.ruleId === 'long-unsigned')).toBe(false);
  });

  it.each(['```md\n# Example heading\n```\n\n', '<!-- # Example heading -->\n\n', '> # Quoted heading\n\n', '~~~md\n1. First item\n2. Second item\n3. Third item\n~~~\n\n'])('ignores protected signposts: %s', prefix => {
    expect(warnings(prefix + fixture('signposts-positive.md')).some(d => d.ruleId === 'long-unsigned')).toBe(true);
  });

  it('requires more than 600 prose words and ignores protected word counts', () => {
    const body = Array(100).fill('Workers inspect pending requests before every restart.').join(' ');
    expect(warnings(body).some(d => d.ruleId === 'long-unsigned')).toBe(true);
    const short = body.split(' ').slice(0, 600).join(' ');
    expect(warnings(short).some(d => d.ruleId === 'long-unsigned')).toBe(false);
    expect(warnings('A short answer.\n\n```text\n' + body + '\n```')).toEqual([]);
  });

  it('resets paragraph links at headings and compares lexical stems or connectives', () => {
    const paragraphs = fixture('links-positive.md').trim().split('\n\n');
    expect(warnings(paragraphs.join('\n\n## New subject\n\n')).some(d => d.ruleId === 'paragraph-link-gap')).toBe(false);
    expect(warnings(paragraphs.slice(0, 2).join('\n\n')).some(d => d.ruleId === 'paragraph-link-gap')).toBe(false);
    expect(warnings(paragraphs.map((p, i) => i ? `However, ${p}` : p).join('\n\n')).some(d => d.ruleId === 'paragraph-link-gap')).toBe(false);
    expect(warnings(fixture('links-negative.md')).some(d => d.ruleId === 'paragraph-link-gap')).toBe(false);
  });

  it('does not count shared numbers or short function-like tokens as lexical links', () => {
    const paragraphs = fixture('links-positive.md').trim().split('\n\n');
    const content = paragraphs.map(p => `${p} 123 456 789 cat.`).join('\n\n');
    expect(warnings(content).filter(d => d.ruleId === 'paragraph-link-gap')).toHaveLength(2);
  });

  it('keeps UTF-16 spans after Unicode and CRLF, and protects Markdown and caller contexts', () => {
    const nested = fixture('nesting-positive.md').trim();
    const content = `# 🧵 Details\r\n\r\n${nested}\r\n`;
    const [d] = warnings(content);
    expect(d.start).toBe(content.indexOf(nested));
    expect(d.text).toBe(nested);
    for (const protectedText of [`\`${nested}\``, `> ${nested}`, `- ${nested}`, `"${nested}"`, `~~~text\n${nested}\n~~~~`, `<!-- ${nested} -->`, `    ${nested}`]) expect(warnings(protectedText)).toEqual([]);
    expect(warnings(nested, { contexts: [{ start: 0, end: nested.length, context: 'literal' }] })).toEqual([]);
  });

  it('supports disabled rules and retained exceptions without promoting warnings to requirements', () => {
    const content = fixture('nesting-positive.md');
    const [d] = warnings(content);
    const override = { id: d.ruleId, phrase: d.text, authority: 'user', explanation: 'Required', suggestion: 'Review' };
    expect(warnings(content, { overrides: [{ ...override, enabled: false }] })).toEqual([]);
    expect(warnings(content, { overrides: [override] })).toEqual([d]);
    const exceptions = [{ ruleId: d.ruleId, start: d.start, end: d.end, contentHash: writingContentHash(content), reason: 'Needed to preserve the condition.' }];
    expect(warnings(content, { exceptions })[0].resolution).toBe('retained');
  });

  it('validates exchanged fixtures and rejects gates, unknown fields and missing low confidence', () => {
    const valid = JSON.parse(fixture('diagnostic-valid.json'));
    expect(validate(valid)).toBe(true);
    expect(validate(JSON.parse(fixture('diagnostic-invalid.json')))).toBe(false);
    for (const changed of [{ ...valid, authority: 'user' }, { ...valid, tier: 'cut' }, { ...valid, score: 30 }, { ...valid, ruleId: 'answer-not-front-loaded' }]) expect(validate(changed)).toBe(false);
  });
});
