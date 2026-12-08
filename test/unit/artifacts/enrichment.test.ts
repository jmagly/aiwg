/**
 * Semantic enrichment tests — prompt validation + sidecar store.
 *
 * @implements #1204
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENRICHMENT_PROMPT, validateEnrichmentOutput } from '../../../src/artifacts/enrichment/prompt.js';
import {
  computeContentHash,
  get,
  has,
  list,
  put,
  remove,
  reset,
  resolveSemanticRoot,
  sanitizeId,
} from '../../../src/artifacts/enrichment/store.js';
import type { SemanticFields } from '../../../src/artifacts/enrichment/types.js';
import { main as enrich } from '../../../src/artifacts/enrichment/cli.js';

const fields = (overrides: Partial<SemanticFields> = {}): SemanticFields => ({
  summary:         'A brief summary',
  declaredSymbols: ['fooFunc', 'BarType'],
  citations:       ['REF-001', 'src/auth/login.ts'],
  inferredTags:    ['authentication'],
  openQuestions:   [],
  enrichedAt:      '2026-05-09T00:00:00Z',
  enrichedBy:      'rlm-batch',
  enrichedHash:    'a'.repeat(64),
  ...overrides,
});

describe('enrichment prompt', () => {
  it('canonical prompt is a non-empty string', () => {
    expect(ENRICHMENT_PROMPT.length).toBeGreaterThan(100);
    expect(ENRICHMENT_PROMPT).toContain('summary');
    expect(ENRICHMENT_PROMPT).toContain('declared_symbols');
    expect(ENRICHMENT_PROMPT).toContain('citations');
    expect(ENRICHMENT_PROMPT).toContain('inferred_tags');
    expect(ENRICHMENT_PROMPT).toContain('open_questions');
  });

  it('validates well-formed output as ok', () => {
    const issues = validateEnrichmentOutput({
      summary: 'a',
      declared_symbols: [],
      citations: [],
      inferred_tags: [],
      open_questions: [],
    });
    expect(issues).toEqual([]);
  });

  it('rejects non-object input', () => {
    expect(validateEnrichmentOutput(null)).not.toEqual([]);
    expect(validateEnrichmentOutput('string')).not.toEqual([]);
    expect(validateEnrichmentOutput([])).toEqual(expect.arrayContaining([
      expect.stringContaining('summary'),
    ]));
  });

  it('rejects missing summary', () => {
    const issues = validateEnrichmentOutput({
      declared_symbols: [],
      citations: [],
      inferred_tags: [],
      open_questions: [],
    });
    expect(issues).toContain('summary must be a string');
  });

  it('rejects non-array citation field', () => {
    const issues = validateEnrichmentOutput({
      summary: 'a',
      declared_symbols: [],
      citations: 'oops',
      inferred_tags: [],
      open_questions: [],
    });
    expect(issues).toContain('citations must be a string array');
  });

  it('rejects non-string array entries', () => {
    const issues = validateEnrichmentOutput({
      summary: 'a',
      declared_symbols: [42],
      citations: [],
      inferred_tags: [],
      open_questions: [],
    });
    expect(issues).toContain('declared_symbols must contain only strings');
  });
});

describe('enrichment store', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aiwg-enrichment-test-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('round-trips put → has → get', () => {
    const f = fields();
    put(root, 'src/auth/login.ts', f);
    expect(has(root, 'src/auth/login.ts')).toBe(true);
    const got = get(root, 'src/auth/login.ts');
    expect(got.summary).toBe('A brief summary');
    expect(got.declaredSymbols).toEqual(['fooFunc', 'BarType']);
    expect(got).toEqual(f);
  });

  it('sanitizes id paths to filesystem-safe names', () => {
    expect(sanitizeId('src/auth/login.ts')).toBe('v2~src%2Fauth%2Flogin.ts');
    expect(sanitizeId('REF-001')).toBe('v2~REF-001');
    expect(sanitizeId('foo bar/baz')).toBe('v2~foo%20bar%2Fbaz');
    expect(sanitizeId("a!*'()\\b")).toBe('v2~a%21%2A%27%28%29%5Cb');
  });

  it('keeps nested and double-underscore ID enrichments distinct', () => {
    const nested = fields({ summary: 'nested path' });
    const flat = fields({ summary: 'flat path' });
    const nestedPath = put(root, 'src/a.ts', nested);
    const flatPath = put(root, 'src__a.ts', flat);

    expect(get(root, 'src/a.ts')).toEqual(nested);
    expect(get(root, 'src__a.ts')).toEqual(flat);
    expect(nestedPath).not.toBe(flatPath);
    expect(remove(root, 'src/a.ts')).toBe(true);
    expect(has(root, 'src/a.ts')).toBe(false);
    expect(get(root, 'src__a.ts')).toEqual(flat);
  });

  it('lists both colliding legacy IDs exactly with independent staleness', () => {
    put(root, 'src/a.ts', fields({ enrichedHash: 'nested' }));
    put(root, 'src__a.ts', fields({ enrichedHash: 'flat' }));

    const summaries = list(root, { 'src/a.ts': 'nested', 'src__a.ts': 'changed' });
    expect(summaries.map(({ artifactId }) => artifactId).sort()).toEqual(
      ['src/a.ts', 'src__a.ts'].sort(),
    );
    expect(summaries.find(({ artifactId }) => artifactId === 'src/a.ts')?.isStale).toBe(false);
    expect(summaries.find(({ artifactId }) => artifactId === 'src__a.ts')?.isStale).toBe(true);
  });

  it('round-trips punctuation, escape sequences and Unicode without collisions', () => {
    const ids = ['foo bar', 'foo_bar', 'foo?bar', 'foo%20bar', 'é/文.md', 'é__文.md',
      'src%2Fa.ts', 'v2~src/a.ts', 'a\\b', 'a/b', '../a'];
    const paths = ids.map((id) => put(root, id, fields({ summary: id })));
    expect(new Set(paths).size).toBe(ids.length);
    for (const id of ids) expect(get(root, id).summary).toBe(id);
    expect(list(root, {}).map(({ artifactId }) => artifactId).sort()).toEqual(ids.sort());
  });

  it('ignores legacy sidecars as cache misses until regenerated or reset', () => {
    writeFileSync(join(root, 'src__a.ts.json'), JSON.stringify(fields()));
    writeFileSync(join(root, 'REF-001.json'), JSON.stringify(fields()));
    for (const id of ['src/a.ts', 'src__a.ts', 'REF-001']) {
      expect(has(root, id)).toBe(false);
      expect(() => get(root, id)).toThrow(`No enrichment for: ${id}`);
      expect(remove(root, id)).toBe(false);
    }
    expect(list(root, {})).toEqual([]);
    put(root, 'src/a.ts', fields({ summary: 'regenerated' }));
    expect(get(root, 'src/a.ts').summary).toBe('regenerated');
    expect(list(root, {}).map(({ artifactId }) => artifactId)).toEqual(['src/a.ts']);
    expect(reset(root).removed).toBe(3);
  });

  it('ignores malformed or noncanonical encoded sidecar names', () => {
    for (const name of ['v2~bad%GG', 'v2~src%2fa.ts']) {
      writeFileSync(join(root, `${name}.json`), JSON.stringify(fields()));
    }
    expect(list(root, {})).toEqual([]);
  });

  it('emits distinct plan output paths matching store writes', async () => {
    mkdirSync(join(root, 'src'));
    const ids = [join(root, 'src/a.ts'), join(root, 'src__a.ts')];
    for (const id of ids) writeFileSync(id, 'export const a = 1;');
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await enrich(['--using-rlm', '--files', ids.join(','), '--json']);

    const { plans } = JSON.parse(log.mock.calls[0][0]);
    expect(plans).toHaveLength(2);
    expect(new Set(plans.map((plan: { outputPath: string }) => plan.outputPath)).size).toBe(2);
    for (const plan of plans) {
      expect(plan.outputPath).toBe(put(resolveSemanticRoot(root), plan.artifactId, fields()));
    }
  });

  it('remove returns false when nothing to remove', () => {
    expect(remove(root, 'nope')).toBe(false);
    put(root, 'a', fields());
    expect(remove(root, 'a')).toBe(true);
    expect(has(root, 'a')).toBe(false);
  });

  it('reset wipes all enrichment data', () => {
    put(root, 'a', fields());
    put(root, 'b', fields());
    const r = reset(root);
    expect(r.removed).toBe(2);
    expect(has(root, 'a')).toBe(false);
    expect(has(root, 'b')).toBe(false);
    expect(() => get(root, 'a')).toThrow('No enrichment for: a');
    expect(() => get(root, 'b')).toThrow('No enrichment for: b');
    expect(list(root, {})).toEqual([]);
    expect(reset(root)).toEqual({ removed: 0 });
  });

  it('list flags stale entries when current hash differs', () => {
    put(root, 'src/foo.ts', fields({ enrichedHash: 'a'.repeat(64) }));
    const summaries = list(
      root,
      { 'src/foo.ts': 'b'.repeat(64) },     // current hash differs → stale
      new Date('2026-05-10T00:00:00Z'),
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.isStale).toBe(true);
  });

  it('list marks entries as fresh when hashes match', () => {
    put(root, 'src/foo.ts', fields({ enrichedHash: 'a'.repeat(64) }));
    const summaries = list(
      root,
      { 'src/foo.ts': 'a'.repeat(64) },
      new Date('2026-05-10T00:00:00Z'),
    );
    expect(summaries[0]?.isStale).toBe(false);
  });

  it('computeContentHash is deterministic sha256', () => {
    const h1 = computeContentHash('hello world');
    const h2 = computeContentHash('hello world');
    expect(h1).toEqual(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(computeContentHash('different')).not.toEqual(h1);
  });

  it('resolveSemanticRoot returns absolute path', () => {
    expect(resolveSemanticRoot('/some/proj')).toBe('/some/proj/.aiwg/index/semantic');
  });
});
