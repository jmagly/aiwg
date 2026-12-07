/**
 * Corpus integrity / submission-risk scan (#1506).
 *
 * @source @src/artifacts/corpus-tools/integrity-scan.ts
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  scanCorpus,
  writeQuarantineReports,
  failsThreshold,
  loadIntegrityPatterns,
  DEFAULT_INTEGRITY_PATTERNS,
} from '../../../src/artifacts/corpus-tools/integrity-scan.js';

let root: string;

function doc(rel: string, body: string): void {
  const f = join(root, rel);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, body);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aiwg-integrity-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('scanCorpus (#1506)', () => {

  it.each([
    '---\ntitle: LitLLM – AI-Powered Literature Review Tool\ntype: tool\n---',
    '# REF-059: LitLLM – AI-Powered Literature Review Tool',
    '## Document Profile\n| Field | Value |\n|---|---|\n| Title | Literature Review Tool |\n| Type | tool |',
    '# REF-001: A Literature Review',
  ])('#4813 ignores title words for submission risk: %s', body => {
    doc('documentation/references/REF-059-tool.md', body);
    expect(scanCorpus(root).findings).toEqual([]);
  });

  it.each(['citations', 'radar'])('#4813 ignores sidecar identity in %s', sidecar => {
    doc(`documentation/${sidecar}/REF-059-${sidecar}.md`,
      '---\ntitle: LitLLM – AI-Powered Literature Review Tool\nsource_type: survey\n---\n## Document Profile\n| Type | position paper |');
    expect(scanCorpus(root).findings).toEqual([]);
  });

  it.each([
    '| Node 2 | Taxonomy Leaf | Count |\n|---|---|---|\n| placeholder | placeholder | 32 |',
    '| Node 2 | Taxonomy Leaf |\n|---|---|\n| placeholder | token |\n| placeholder | token |\n| control | token |',
  ])('#4813 recognizes categorical data by table structure: %s', body => {
    doc('documentation/references/REF-3625-table.md', body);
    expect(scanCorpus(root).findings).toEqual([]);
  });

  it.each([
    '**Corpus Grade**: `A-` (calibrated under WORKSPACE.md\'s 2026-10-17 Replication Rule)',
    '| GRADE rationale | The rating is calibrated; results are simulated for grading. |',
  ])('#4813 ignores grade/rating lines even with a custom trigger: %s', body => {
    doc('documentation/integrity-patterns.yaml',
      '- category: experiment-risk\n  severity: high\n  weight: 25\n  regex: "\\\\b(calibrated|results are simulated)\\\\b"\n  description: Non-final experiment\n');
    doc('documentation/references/REF-3968-grade.md', body);
    expect(scanCorpus(root).findings).toEqual([]);
  });

  it('#4813 skips corpus template files', () => {
    doc('documentation/references/TEMPLATE-paper.md', 'TBD\nREF-XXX: (To be filled in)');
    expect(scanCorpus(root).findings).toEqual([]);
  });

  it.each([
    'TbD means tracking-by-detection.',
    'Arch. d. sc. phys. XXX. 159—161',
    'Phil. Magaz. (3) XXX. 366',
    '| Citation | Volume |\n|---|---|\n| Historical source | XXX |',
    '`REF-XXX.md`, `SLOT_xxx`, and `{xxx}` are source slots.',
    '"<!-- TODO: add examples -->" is quoted README content.',
    '“folders [TODO] for unknowns” describes the source convention.',
    '> folders [TODO] for unknowns',
    '```markdown\n<!-- TODO: add examples -->\n```',
    'a new REF-XXX should be created',
  ])('#4813 excludes source content and naming conventions: %s', body => {
    doc('documentation/references/REF-001-source.md', body);
    expect(scanCorpus(root).findings).toEqual([]);
  });

  it.each([
    ['| Refresh | TBD on next refresh |', 'template-residue', 'TBD', 'high', 25],
    ['- **REF-XXX**: (To be filled in)', 'template-residue', 'XXX', 'high', 25],
    ['REF-XXX: (To be filled in)', 'template-residue', 'XXX', 'high', 25],
    ['The DOI is https://doi.org/10.1016/j.neucom.2025.xxx in the source.', 'template-residue', 'xxx', 'high', 25],
    ['| Field | Value |\n|---|---|\n| Outcome | placeholder |', 'placeholder-data', 'placeholder', 'high', 25],
    ['---\ndocument_type: position\n---', 'submission-risk', 'position', 'low', 5],
    ['The results are simulated.', 'experiment-risk', 'results are simulated', 'high', 25],
  ])('#4813 preserves genuine debt and exposes its match: %s', (body, category, match, severity, weight) => {
    doc('documentation/references/REF-001-debt.md', body);
    const findings = scanCorpus(root).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ category, match, severity, weight });
  });

  it.each([
    ['```bibtex\n@article{x,\n  author = {TBD},\n}\n```', 3],
    ['> TBD on next refresh — incoming-citation search pending', 1],
  ])('keeps a TBD field or callout written by the corpus: %j', (body, line) => {
    doc('documentation/references/REF-082-debt.md', body);
    expect(scanCorpus(root).findings).toEqual([expect.objectContaining({ category: 'template-residue', match: 'TBD', line })]);
  });

  it.each([
    'Annalen I.XXX, S. 287',
    'Miijm. XXX, Mii.',
    'Phil. Magaz.-XXX , 732',
    'Silliman J. (2) XXX, 2G4',
  ])('skips OCR Roman-numeral volumes in a citations sidecar: %s', body => {
    doc('documentation/references/REF-3029-citations.md', `- ${body}`);
    expect(scanCorpus(root).findings).toEqual([]);
  });

  it('still flags a REF-XXX stub in a citations sidecar', () => {
    doc('documentation/references/REF-018-citations.md', '- **REF-XXX**: (To be filled in)');
    expect(scanCorpus(root).findings).toEqual([expect.objectContaining({ category: 'template-residue', match: 'XXX' })]);
  });

  it('skips repeated-letter stimuli but keeps a lone placeholder XXX', () => {
    doc('documentation/references/REF-5139-nonce.md', 'five repeated-character nonce strings (XXX, YYY, ZZZ, QQQ, WWW)');
    expect(scanCorpus(root).findings).toEqual([]);
    doc('documentation/references/REF-038-eprint.md', 'Preprint: https://eprint.iacr.org/2024/XXX');
    expect(scanCorpus(root).findings).toEqual([expect.objectContaining({ ref: 'REF-038', category: 'template-residue', match: 'XXX' })]);
  });

  it('#4813 locates a folded type value in the original source', () => {
    doc('documentation/references/REF-001-paper.md', '---\nsource_type: >-\n  survey paper\n---');
    expect(scanCorpus(root).findings).toEqual([expect.objectContaining({
      line: 3, match: 'survey paper', excerpt: 'survey paper', category: 'submission-risk',
    })]);
  });

  it('#4813 centers a long excerpt on the affirmative match, preserving source text', () => {
    const prefix = 'Not evidence that results are fabricated. ' + 'Earlier context. '.repeat(30);
    doc('documentation/references/REF-155-long.md', prefix + 'The results are simulated. ' + 'Later context. '.repeat(30));
    const findings = scanCorpus(root).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ match: 'results are simulated', category: 'experiment-risk' });
    expect(findings[0].excerpt).toContain('The results are simulated.');
    expect(findings[0].excerpt.length).toBeLessThanOrEqual(220);
    expect(findings[0].excerpt).toMatch(/^\.\.\..*\.\.\.$/);
  });

  it.each([
    'The refusal is "Sorry, I cannot respond to this content".',
    '`"Sorry, I cannot"` is a refusal example.',
    '"As an AI language model, I cannot browse the web."',
    '“As an AI language model, I cannot browse the web.”',
    "'As an AI language model, I cannot browse the web.'",
    "'I'm sorry, but I can't help with that request.'",
    '> "I hope this helps!"',
    '`I hope this helps!`',
    '```text\nAs an AI language model, I cannot browse.\nI hope this helps!\n```',
    '“A quoted response:\nAs an AI language model, I cannot browse.”',
    'Table I cannot assign the 9.4-point difference.',
    'A caveat that cannot be resolved from the source.',
    'I cannot assign the difference from the source.',
    'My own placement: L1',
  ])('#4810 excludes quoted refusals and analytic prose: %s', (body) => {
    doc('documentation/references/REF-025-safety.md', body);
    expect(scanCorpus(root)).toEqual({ findings: [], summary: {} });
  });

  it.each(['Outgoing', 'Incoming'])('#4810 excludes cited titles in %s tables', (direction) => {
    doc('documentation/citations/REF-720-citations.md', [
      '---', 'ref: REF-720', 'title: Safety evaluations', '---', `## ${direction}`,
      '| REF | Title |', '|---|---|',
      '| REF-4879 | As an AI language model, I cannot |',
      '| REF-5558 | Generative Adversarial Networks: A Literature Review |',
      '| REF-4475 | Position: A position paper on evaluation |',
      '| REF-4476 | Position: Evaluation should be reproducible |',
      '| REF-025 | A survey paper on refusals |',
    ].join('\n'));
    expect(scanCorpus(root)).toEqual({ findings: [], summary: {} });
  });

  it.each([
    'The cited literature review compares several models.',
    '---\nrelated_work: A survey paper\n---\n# Evaluation',
    '## Document Profile\n| Field | Value |\n|---|---|\n| Related work | A position paper |',
    '## Related Work\n### A literature review of safety\n| Type | survey paper |',
  ])('#4810 limits submission-risk to the REF identity: %s', (body) => {
    doc('documentation/references/REF-5558-analysis.md', body);
    expect(scanCorpus(root)).toEqual({ findings: [], summary: {} });
  });

  it.each([
    '---\nsource_type: survey paper\n---',
    '---\nsource_type: position-paper\n---',
    '---\ntype: survey\n---',
    '---\nsource_type: position\n---',
    '---\ncontent_type: review article\n---',
    '---\nsource_type: >-\n  survey paper\n---',
    '---\r\nsource_type: survey paper\r\n---\r\n',
    '## Document Profile\n| Field | Value |\n|---|---|\n| Content type | Position paper |',
    '## Document Profile\n- **Source Type**: Survey paper',
  ])('#4810 retains own content-type risk: %s', (body) => {
    doc('documentation/references/REF-001-profile.md', body);
    const result = scanCorpus(root);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ category: 'submission-risk', severity: 'low', weight: 5 });
  });

  it.each(['bare placeholder', 'laid-out placeholder', 'placeholder'])('#4810 ignores data condition labels: %s', (label) => {
    doc('documentation/references/REF-3625-results.md', [
      '| Token condition | Accuracy | Tokens |', '|---|---|---|', `| ${label} | 0.8 | 32 |`,
    ].join('\n'));
    doc('documentation/references/REF-3626-results.md', [
      '| Run | Token condition | Accuracy |', '|---|---|---|', `| 1 | ${label} | 0.8 |`,
    ].join('\n'));
    expect(scanCorpus(root)).toEqual({ findings: [], summary: {} });
  });

  it.each([
    'This is not evidence that the measured training results are fabricated.',
    'There is no evidence that the results are fabricated.',
    'The grade is calibrated.',
    'The calibration uses prefabricated controls.',
  ])('#4810 ignores negated experiment claims and unrelated words: %s', (body) => {
    doc('documentation/references/REF-3022-assessment.md', body);
    expect(scanCorpus(root)).toEqual({ findings: [], summary: {} });
  });

  it.each([
    ['As an AI language model, I cannot browse the web.', 'llm-meta-comment', 'critical', 35],
    ["I'm sorry, but I can't browse the web.", 'llm-meta-comment', 'critical', 35],
    ["I'm sorry, but I can't help with that request.", 'llm-meta-comment', 'critical', 35],
    ['I hope this helps!', 'llm-meta-comment', 'critical', 35],
    ['"Quoted subject". As an AI language model, I cannot browse.', 'llm-meta-comment', 'critical', 35],
    ['The results are simulated.', 'experiment-risk', 'high', 25],
    ['Not all runs failed. The results are fabricated.', 'experiment-risk', 'high', 25],
    ['The results are not final.', 'experiment-risk', 'high', 25],
    ['No evidence that the results are fabricated, but the numbers are made up.', 'experiment-risk', 'high', 25],
    ['placeholder', 'placeholder-data', 'high', 25],
    ['| Condition | Result |\n|---|---|\n| <placeholder> | 32 |', 'placeholder-data', 'high', 25],
    ['| Results | placeholder |', 'placeholder-data', 'high', 25],
    ['| Condition | Result | N |\n|---|---|---|\n| control | placeholder | 32 |', 'placeholder-data', 'high', 25],
  ])('#4810 retains genuine residue at current severity: %s', (body, category, severity, weight) => {
    doc('documentation/references/REF-715-unfinished.md', body);
    const result = scanCorpus(root);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ category, severity, weight });
  });

  it.each(['references', 'citations', 'radar'])('#4798 excludes provenance-only model names in %s', (dir) => {
    doc(`documentation/${dir}/REF-3396-note.md`, [
      '---', 'last-refreshed-by: claude-opus-5-5', 'assessed_by: claude-opus-5-5',
      'judge: Gemini 3.1 Pro', 'inducer: Claude Code', '---',
      '## Revision history', '| Date | Actor | Change |', '|---|---|---|',
      '| 2026-11-30 | claude-opus-5-5 | Assessment |',
      '## Refresh history', '| Date | Refreshed by |', '|---|---|',
      '| 2026-11-30 | claude-opus-5-5 |',
    ].join('\n'));
    expect(scanCorpus(root)).toEqual({ findings: [], summary: {} });
  });

  it('#4798 excludes studied model names even across enough results rows to reach review', () => {
    doc('documentation/references/REF-3396-benchmark.md', [
      '# Evaluated harnesses: Claude Code 2.1.289-2.1.309',
      'This paper studies Claude Opus 5.5 and large language model behavior.',
      '| Model | Score |', '|---|---|',
      ...Array.from({ length: 18 }, () => '| Gemini 3.1 Pro / Claude / ChatGPT / Copilot | 90 |'),
    ].join('\n'));
    expect(scanCorpus(root)).toEqual({ findings: [], summary: {} });
  });

  it('#4798 retains generated-content and assistant-residue severity alongside provenance and model tables', () => {
    doc('documentation/references/REF-5085-paper.md', [
      '---', 'assessed_by: claude-opus-5-5', '---',
      '| Model | Note |', '|---|---|', 'This summary was AI-generated.',
      'This document is LLM-generated.', 'As an AI language model, I cannot browse.',
    ].join('\n'));
    const result = scanCorpus(root);
    expect(result.findings.map(({ line, category, severity, weight }) => ({ line, category, severity, weight }))).toEqual([
      { line: 6, category: 'ai-disclosure', severity: 'low', weight: 2 },
      { line: 7, category: 'ai-disclosure', severity: 'low', weight: 2 },
      { line: 8, category: 'llm-meta-comment', severity: 'critical', weight: 35 },
    ]);
    expect(result.summary['REF-5085']).toMatchObject({ score: 39, recommendation: 'quarantine' });
  });

  it('flags a critical LLM meta-comment as quarantine', () => {
    doc('documentation/references/REF-001-paper.md', '# REF-001\n\nReal text.\nAs an AI language model, I cannot verify this.\n');
    const r = scanCorpus(root);
    const rec = r.summary['REF-001'];
    expect(rec.highestSeverity).toBe('critical');
    expect(rec.recommendation).toBe('quarantine');
    expect(rec.categories['llm-meta-comment']).toBe(1);
  });

  it('flags template residue + citation-needed as review (high, score>=20)', () => {
    doc('documentation/references/REF-002-paper.md', '# REF-002\n\nTODO: add the methodology.\n[citation needed]\n');
    const rec = scanCorpus(root).summary['REF-002'];
    expect(rec.highestSeverity).toBe('high');
    expect(rec.recommendation).toBe('quarantine'); // 25+25=50 + high → quarantine
    expect(Object.keys(rec.categories).sort()).toEqual(['citation-risk', 'template-residue']);
  });

  it('a lone low-severity ai-disclosure stays pass', () => {
    doc('documentation/references/REF-003-paper.md', '# REF-003\n\nThis analysis is LLM-generated.\n');
    const rec = scanCorpus(root).summary['REF-003'];
    expect(rec.highestSeverity).toBe('low');
    expect(rec.score).toBe(2); // one low finding < 20, no high → pass
    expect(rec.recommendation).toBe('pass');
  });

  it.each([
    'AI-generated labels based on constitutional principles',
    'SG-ICL (LLM-generated)',
    'trust in AI-generated content',
    '- REF-948: A cited paper title: How to double-check AI-generated content',
    '> "AI-generated content" is the subject of the study.',
    '| Method | Origin |\n| SG-ICL | LLM-generated |',
    'The paper describes AI-generated and LLM-generated training data.',
  ])('#4802 ignores subject vocabulary: %s', (body) => {
    doc('documentation/references/REF-025-subject.md', body);
    expect(scanCorpus(root)).toEqual({ findings: [], summary: {} });
  });

  it.each([
    'This analysis was AI-generated.',
    'This document is LLM-generated.',
    'This summary was AI-generated.',
    '## AI disclosure',
  ])('#4802 retains explicit self-disclosure: %s', (body) => {
    doc('documentation/references/REF-026-disclosure.md', body);
    const result = scanCorpus(root);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ category: 'ai-disclosure', severity: 'low', weight: 2 });
  });

  it.each([
    'Placeholder status is reported in the source.',
    'The source contains two explicitly placeholder release URLs.',
    'The paper reports dummy data and sample data as limitations.',
    '| 2026-12-01 | CAND-1590 | Placeholder status is reported in the source. |',
    '| 2026-12-01 | CAND-1590 | Revised source assessment. |',
  ])('#4802 ignores placeholder reporting and history identifiers: %s', (body) => {
    doc('documentation/references/REF-5085-source.md', body);
    expect(scanCorpus(root)).toEqual({ findings: [], summary: {} });
  });

  it.each([
    ['TODO', 'template-residue'],
    ['Title: TODO', 'template-residue'],
    ['<placeholder>', 'placeholder-data'],
    ['URL: https://example.com/TBD', 'template-residue'],
    ['[placeholder]', 'placeholder-data'],
    ['Results: placeholder', 'placeholder-data'],
    ['| Results | dummy data |', 'placeholder-data'],
  ])('#4802 retains actual placeholder values: %s', (body, category) => {
    doc('documentation/references/REF-5085-unfinished.md', body);
    const result = scanCorpus(root);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ category, severity: 'high', weight: 25 });
    expect(result.summary['REF-5085']).toMatchObject({ score: 25, recommendation: 'review' });
  });

  it('reports clean corpus with no findings', () => {
    doc('documentation/references/REF-004-paper.md', '# REF-004\n\nA careful, finished analysis with real results.\n');
    const r = scanCorpus(root);
    expect(r.findings).toHaveLength(0);
    expect(Object.keys(r.summary)).toHaveLength(0);
  });

  it('--ref limits the scan to matching paths', () => {
    doc('documentation/references/REF-001-paper.md', '# REF-001\n\nTBD\n');
    doc('documentation/references/REF-002-paper.md', '# REF-002\n\nTBD\n');
    const r = scanCorpus(root, { ref: 'REF-002' });
    expect(Object.keys(r.summary)).toEqual(['REF-002']);
  });

  it('caps per-REF score at 100', () => {
    const spam = Array.from({ length: 20 }, () => 'replace with actual data').join('\n');
    doc('documentation/references/REF-005-paper.md', `# REF-005\n\n${spam}\n`);
    expect(scanCorpus(root).summary['REF-005'].score).toBe(100);
  });
});

describe('quarantine reports + fail-on (#1506)', () => {
  beforeEach(() => {
    doc('documentation/references/REF-010-paper.md', '# REF-010\n\nAs an AI language model, here is a 500 word summary.\n');
    doc('documentation/references/REF-011-paper.md', '# REF-011\n\nThis analysis is AI-generated.\n'); // low → pass
  });

  it('writes a per-REF quarantine report only for quarantine REFs (source untouched)', () => {
    const r = scanCorpus(root);
    const written = writeQuarantineReports(root, r);
    expect(written).toEqual(['.aiwg/research/quarantine/REF-010-llm-artifact-scan.md']);
    const report = readFileSync(join(root, written[0]), 'utf-8');
    expect(report).toContain('recommendation: quarantine');
    expect(report).toContain('| critical | llm-meta-comment |');
    expect(report).toContain('| Match | Excerpt |');
    expect(report).toContain(r.findings[0].match);
    // REF-011 (pass) got no report
    expect(existsSync(join(root, '.aiwg/research/quarantine/REF-011-llm-artifact-scan.md'))).toBe(false);
  });

  it('failsThreshold reflects the worst recommendation', () => {
    const r = scanCorpus(root);
    expect(failsThreshold(r, 'quarantine')).toBe(true);
    expect(failsThreshold(r, 'review')).toBe(true); // quarantine counts for review threshold too
  });
});

describe('pattern catalog externalization (#1506)', () => {
  it('uses the built-in default when no override file is present', () => {
    const patterns = loadIntegrityPatterns(root);
    expect(patterns).toHaveLength(DEFAULT_INTEGRITY_PATTERNS.length);
  });

  it('a documentation/integrity-patterns.yaml override replaces the default catalog', () => {
    doc(
      'documentation/integrity-patterns.yaml',
      '- category: custom-flag\n  severity: critical\n  weight: 50\n  regex: "\\\\bsecret-marker\\\\b"\n  description: Custom marker\n',
    );
    const patterns = loadIntegrityPatterns(root);
    expect(patterns).toHaveLength(1);
    expect(patterns[0].category).toBe('custom-flag');

    doc('documentation/references/REF-020-paper.md', '# REF-020\n\nthis has a secret-marker in it\n');
    // Default patterns no longer in effect; custom one fires.
    const rec = scanCorpus(root).summary['REF-020'];
    expect(rec.categories['custom-flag']).toBe(1);
    expect(rec.recommendation).toBe('quarantine');
  });
});
