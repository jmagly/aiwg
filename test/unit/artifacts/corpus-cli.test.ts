/**
 * `aiwg corpus` router smoke tests (#1498).
 *
 * @source @src/artifacts/corpus-tools/cli.ts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { corpusMain } from '../../../src/artifacts/corpus-tools/cli.js';
import { findPreviousSnapshot } from '../../../src/artifacts/corpus-tools/snapshot.js';
import { scanCorpus } from '../../../src/artifacts/corpus-tools/integrity-scan.js';

let root: string;
const saved = process.env.AIWG_CORPUS_ROOT;

function write(rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
}

beforeEach(() => {
  delete process.env.AIWG_CORPUS_ROOT; // corpus root resolves to cwd (the tmp corpus)
  root = mkdtempSync(join(tmpdir(), 'aiwg-corpuscli-'));
  write('documentation/radar/clusters.yaml', `pid-control:\n  - "600-605"\n`);
  write('documentation/references/REF-600-pid.md', `# REF-600\n- **Quality**: A-\n`);
  write('documentation/citations/REF-600-citations.md', `---\nref: REF-600\ntitle: PID\nauthors:\n  - "Lee, Sam"\n---\n`);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (saved === undefined) delete process.env.AIWG_CORPUS_ROOT;
  else process.env.AIWG_CORPUS_ROOT = saved;
});

describe('corpusMain', () => {
  it.each([false, true])('#4797 --details lists every review finding (out=%s)', async (out) => {
    write('documentation/references/REF-3396-paper.md', '# REF-3396\nThis analysis was AI-generated.\n'.repeat(10));
    const result = scanCorpus(root, { ref: 'REF-3396' });
    expect(result.summary['REF-3396']).toMatchObject({ score: 20, recommendation: 'review', findingCount: 10 });
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await corpusMain(['integrity-scan', '--ref', 'REF-3396', '--details', ...(out ? ['--out', 'scan.md'] : [])], root);
    const text = out ? readFileSync(join(root, 'scan.md'), 'utf-8') : stdout.mock.calls.map(([chunk]) => String(chunk)).join('');
    for (const f of result.findings) {
      expect(text).toContain(`${f.path}:${f.line}`);
      expect(text).toContain(`${f.category} [${f.severity}]`);
      expect(text).toContain(f.excerpt);
      expect(text).toContain(`Match: ${f.match}`);
    }
    expect(text.match(/ai-disclosure \[low\]/g)).toHaveLength(10);
  });

  it.each([false, true])('#4797 --json emits the entire ScanResult (out=%s)', async (out) => {
    write('documentation/references/REF-3396-paper.md', 'This analysis was AI-generated.\n'.repeat(10));
    write('documentation/references/REF-3397-paper.md', 'TODO: add methods.\n');
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await corpusMain(['integrity-scan', '--ref', 'REF-3396', '--json', ...(out ? ['--out', 'scan.json'] : [])], root);
    const text = out ? readFileSync(join(root, 'scan.json'), 'utf-8') : stdout.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(JSON.parse(text)).toEqual(scanCorpus(root, { ref: 'REF-3396' }));
    expect(JSON.parse(text).findings.every((finding: { match: string }) => finding.match === 'This analysis was AI-generated')).toBe(true);
  });

  it('#4797 keeps JSON parseable with quarantine and emits before fail-on rejects', async () => {
    write('documentation/references/REF-3396-paper.md', 'As an AI language model, I cannot browse.\n');
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(corpusMain(['integrity-scan', '--json', '--details', '--quarantine', '--fail-on', 'review'], root)).rejects.toThrow(/threshold/);
    expect(JSON.parse(stdout.mock.calls.map(([chunk]) => String(chunk)).join(''))).toEqual(scanCorpus(root));
    expect(console.log).not.toHaveBeenCalled();
    expect(existsSync(join(root, '.aiwg/research/quarantine/REF-3396-llm-artifact-scan.md'))).toBe(true);
  });

  it('#4797 preserves the default summary table and documents both flags', async () => {
    write('documentation/references/REF-3396-paper.md', 'This analysis was AI-generated.\n'.repeat(10));
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await corpusMain(['integrity-scan'], root);
    expect(stdout.mock.calls.map(([chunk]) => String(chunk)).join('')).toBe([
      'LLM Artifact / Integrity Scan', 'Findings: 10', 'REFs flagged: 1', '',
      `${'REF'.padEnd(12)} ${'score'.padEnd(6)} ${'severity'.padEnd(10)} ${'rec'.padEnd(11)} findings  categories`,
      `${'REF-3396'.padEnd(12)} ${'20'.padEnd(6)} ${'low'.padEnd(10)} ${'review'.padEnd(11)} ${'10'.padEnd(8)} ai-disclosure=10`, '',
    ].join('\n'));
    stdout.mockClear();
    await corpusMain(['--help'], root);
    expect(stdout.mock.calls.map(([chunk]) => String(chunk)).join('')).toMatch(/integrity-scan .*\[--details\].*\[--json\]/);
  });

  it('radar-init --ref --write scaffolds a sidecar in the resolved corpus root', async () => {
    await corpusMain(['radar-init', '--ref', 'REF-600', '--write'], root);
    const p = join(root, 'documentation/radar/REF-600-radar.md');
    expect(existsSync(p)).toBe(true);
    const c = readFileSync(p, 'utf-8');
    expect(c).toContain('refresh-cadence: quarterly'); // A- -> quarterly
    expect(c).toContain('cluster: pid-control');
  });

  it('radar-status --out writes the table into the corpus root', async () => {
    await corpusMain(['radar-init', '--ref', 'REF-600', '--write'], root);
    await corpusMain(['radar-status', '--out', 'indices/radar-status.md'], root);
    const out = readFileSync(join(root, 'indices/radar-status.md'), 'utf-8');
    expect(out).toContain('| REF | GRADE | Cadence |');
    expect(out).toContain('REF-600');
  });

  it('radar-report --out writes the freshness report', async () => {
    await corpusMain(['radar-init', '--ref', 'REF-600', '--write'], root);
    await corpusMain(['radar-report', '--out', 'indices/radar-report.md'], root);
    const out = readFileSync(join(root, 'indices/radar-report.md'), 'utf-8');
    expect(out).toContain('# Radar Report');
    expect(out).toContain('**Total radars**: 1');
  });

  it('radar-init without --ref or --all-missing throws', async () => {
    await expect(corpusMain(['radar-init'], root)).rejects.toThrow(/--ref|--all-missing/);
  });

  it('snapshot --format json exposes computed metrics', async () => {
    await corpusMain(['radar-init', '--ref', 'REF-600', '--write'], root);
    write('documentation/radar/REF-600-radar.md', `---\nref: REF-600\ntitle: PID\ntype: radar\ngrade-current: A-\n---\n`);
    write('pdfs/full/REF-600.pdf', 'pdf');
    write('sources/pdfs/full/legacy.pdf', 'legacy');
    const writes: string[] = [];
    const oldWrite = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      await corpusMain(['snapshot', '--format', 'json', '--date', '2026-07-12'], root);
    } finally {
      process.stdout.write = oldWrite;
    }
    const parsed = JSON.parse(writes.join(''));
    expect(parsed.dimensions.papers).toBe(1);
    expect(parsed.dimensions.pdfsFull).toBe(1);
    expect(parsed.gradeOffVocabulary).toBe(0);
    expect(parsed.flow).toBe('agentic/code/frameworks/research-complete/flows/corpus-snapshot.playbook.yaml');
  });

  it('snapshot --write emits a markdown report with computed sections', async () => {
    await corpusMain(['radar-init', '--ref', 'REF-600', '--write'], root);
    write('documentation/radar/REF-600-radar.md', `---\nref: REF-600\ntitle: PID\ntype: radar\ngrade-current: A\n---\n`);
    await corpusMain(['snapshot', '--write', '--date', '2026-07-12'], root);
    const out = readFileSync(join(root, '.aiwg/reports/corpus-snapshot-2026-07-12.md'), 'utf-8');
    expect(out).toContain('type: corpus-snapshot');
    expect(out).toContain('| Papers | 1 |');
    expect(out).toContain('Off-vocabulary GRADE values: 0');
    expect(out).toContain('agentic/code/frameworks/research-complete/flows/corpus-snapshot.playbook.yaml');
  });

  it('snapshot extracts the markdown output block from instruction templates', async () => {
    write('.aiwg/reports/corpus-snapshot-template.md', `# Corpus Snapshot Template\n\n## Instructions\nFill the output format and replace placeholders.\n\n## Output Format\n\n\`\`\`markdown\n---\ntype: corpus-snapshot\ndate: {{date}}\n---\n\n# Corpus Snapshot - {{date}}\n\nOwner: {{Owner}}\n\n## Corpus Dimensions  [COMPUTE]\n\n[COMPUTE]\n\`\`\`\n`);
    await corpusMain(['snapshot', '--write', '--date', '2026-07-12'], root);
    const out = readFileSync(join(root, '.aiwg/reports/corpus-snapshot-2026-07-12.md'), 'utf-8');
    expect(out).toContain('type: corpus-snapshot');
    expect(out).toContain('## Corpus Dimensions');
    expect(out).toContain('| summaries (analysis docs) | 1 | 0 |');
    expect(out).toContain('1 reference entries');
    expect(out).toContain('[ANALYZE: Owner]');
    expect(out).not.toContain('Corpus Snapshot Template');
    expect(out).not.toContain('## Instructions');
    expect(out).not.toContain('```markdown');
    expect(out).not.toContain('{{');
  });

  it('snapshot computes delta against the previous report', async () => {
    write('.aiwg/reports/corpus-snapshot-2026-07-01.md', `---\ntype: corpus-snapshot\ndate: 2026-07-01\npapers: 0\nedges: 0\ndensity: 0\nisolatedNodes: 0\norphanCount: 0\n---\n`);
    await corpusMain(['snapshot', '--delta-only', '--date', '2026-07-12', '--out', 'delta.md'], root);
    const out = readFileSync(join(root, 'delta.md'), 'utf-8');
    expect(out).toContain('Previous snapshot: .aiwg/reports/corpus-snapshot-2026-07-01.md');
    expect(out).toContain('| papers | 0 | 1 | +1 |');
  });

  it.each([
    { dates: ['2026-07-20', '2026-08-01'], requested: '2026-07-12', expected: null },
    { dates: ['2026-07-12'], requested: '2026-07-12', expected: null },
    { dates: ['2026-07-12'], requested: '2026-07-12T12:30:00Z', expected: null },
    { dates: ['2026-07-01', '2026-07-20'], requested: '2026-07-12', expected: '2026-07-01' },
    { dates: ['2026-07-01', '2026-07-10', '2026-07-05', '2026-07-12', '2026-07-20'],
      requested: '2026-07-12', expected: '2026-07-10' },
  ])('selects only the latest report before $requested from $dates', ({ dates, requested, expected }) => {
    for (const date of dates) {
      write(`.aiwg/reports/corpus-snapshot-${date}.md`, `---\ntype: corpus-snapshot\ndate: ${date}\npapers: 1\n---\n`);
    }
    const previous = findPreviousSnapshot(root, requested);
    if (expected === null) expect(previous).toBeNull();
    else expect(previous?.date).toBe(expected);
  });

  it('snapshot --date computes a forward delta when later reports exist', async () => {
    write('.aiwg/reports/corpus-snapshot-2026-07-01.md', '---\ndate: 2026-07-01\npapers: 0\n---\n');
    write('.aiwg/reports/corpus-snapshot-2026-07-20.md', '---\ndate: 2026-07-20\npapers: 9\n---\n');
    await corpusMain(['snapshot', '--delta-only', '--date', '2026-07-12', '--out', 'delta.md'], root);
    const out = readFileSync(join(root, 'delta.md'), 'utf-8');
    expect(out).toContain('Previous snapshot: .aiwg/reports/corpus-snapshot-2026-07-01.md');
    expect(out).toContain('| papers | 0 | 1 | +1 |');
  });

  it('rejects an unknown subcommand', async () => {
    await expect(corpusMain(['frobnicate'], root)).rejects.toThrow(/unknown corpus subcommand/);
  });

  it('help is a no-op (no throw) for no subcommand', async () => {
    await expect(corpusMain([], root)).resolves.toBeUndefined();
  });
});
