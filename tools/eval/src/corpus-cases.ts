// Author corpus inputs and independent arithmetic expectations without importing corpus code.
import type { TestCase } from './models/types.js';

export interface CorpusDesign {
  id: string;
  size: number;
  shape: 'empty' | 'chain' | 'star' | 'ring' | 'complete' | 'pairs';
  offset: number;
  previous: boolean;
  missingSidecars?: boolean;
  legacyPdfs?: boolean;
}
export interface CorpusCase {
  task: TestCase;
  files: Record<string, string>;
  date: string;
}

export function authorCorpusCase(d: CorpusDesign): CorpusCase {
  const date = '2026-11-01';
  const ids = Array.from({ length: d.size }, (_, i) => `REF-${d.offset + i}`);
  const arcs: [number, number][] = [];
  for (let a = 0; a < d.size; a++) for (let b = 0; b < d.size; b++) {
    if (a === b) continue;
    if ((d.shape === 'chain' && b === a + 1)
      || (d.shape === 'star' && a === 0)
      || (d.shape === 'ring' && b === (a + 1) % d.size)
      || d.shape === 'complete'
      || (d.shape === 'pairs' && a % 2 === 0 && b === a + 1)) arcs.push([a, b]);
  }
  const files: Record<string, string> = {};
  const grades: Record<string, number> = { A: 0, B: 0, C: 0, D: 0, Missing: 0 };
  const types: Record<string, number> = {};
  const buckets: Record<string, number> = { '0': 0, '1-2': 0, '3-5': 0, '6-10': 0, '11-20': 0, '20+': 0 };
  const hubs: { ref: string; title: string; in: number; out: number; total: number }[] = [];
  const isolated: string[] = [];
  let citations = 0, radars = 0, pdfs = 0, off = 0;
  const vocabulary = ['A', 'A-', 'B', 'B-', 'C', 'C-', 'D', '', 'X'];
  for (let i = 0; i < d.size; i++) {
    const ref = ids[i], grade = vocabulary[(i + d.offset) % vocabulary.length];
    const type = i % 2 ? 'preprint' : 'paper';
    const outgoing = arcs.filter(([a]) => a === i).map(([, b]) => ids[b]);
    const incoming = arcs.filter(([, b]) => b === i).map(([a]) => ids[a]);
    const total = outgoing.length + incoming.length;
    const bucket = total === 0 ? '0' : total <= 2 ? '1-2' : total <= 5 ? '3-5' : total <= 10 ? '6-10' : total <= 20 ? '11-20' : '20+';
    buckets[bucket]++;
    if (!total) isolated.push(ref);
    hubs.push({ ref, title: `Study ${i}`, in: incoming.length, out: outgoing.length, total });
    if (!grade) grades.Missing++;
    else if (grade === 'X') off++;
    else grades[grade] = (grades[grade] ?? 0) + 1;
    types[type] = (types[type] ?? 0) + 1;
    files[`documentation/references/${ref}-study.md`] = `---\ntitle: Study ${i}\nyear: ${2000 + i}\nauthors: ["Author ${i}"]\ntopics: ["Topic ${i % 3}"]\ntype: ${type}\ngrade: "${grade}"\n---\n\n# Study ${i}\nCompleted observations.\n`;
    if (!d.missingSidecars) {
      citations++;
      files[`documentation/citations/${ref}-citations.md`] = `---\nref: ${ref}\ntitle: Study ${i}\ntype: citation\n---\n\n## Outgoing\n${outgoing.map(id => `| ${id} |`).join('\n')}\n\n## Incoming\n${incoming.map(id => `| ${id} |`).join('\n')}\n`;
    }
    if (i % 2 === 0) {
      radars++;
      files[`documentation/radar/${ref}-radar.md`] = `---\nref: ${ref}\ngrade-current: "${grade}"\n---\n`;
      pdfs++;
      files[`${d.legacyPdfs ? 'sources/' : ''}pdfs/full/${ref}.pdf`] = 'offline fixture bytes\n';
    }
  }
  // Missing sidecars are authored only for the edgeless design.
  if (d.missingSidecars && arcs.length) throw new Error('Missing-sidecar design must be edgeless');
  if (!d.legacyPdfs) files['sources/pdfs/full/ignored.pdf'] = 'fallback must not be double counted\n';
  files['sources/web/source.txt'] = 'Archived local text.\n';
  files['indices/overview.md'] = '# Overview\n';
  files['documentation/profiles/people/PROF-P-example.md'] = '# Example\n';
  const previousPath = ['.aiwg', 'reports', 'corpus-snapshot-2026-10-01.md'].join('/');
  const previous = { papers: d.size + 2, edges: 2, density: 0.25, isolatedNodes: 1, orphanCount: 1 };
  if (d.previous) files[previousPath] = `---\ntype: corpus-snapshot\ndate: 2026-10-01\n${Object.entries(previous).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n`;
  const current: Record<string, number> = { papers: d.size, edges: arcs.length,
    density: Number((d.size > 1 ? arcs.length / (d.size * (d.size - 1)) : 0).toFixed(6)),
    isolatedNodes: isolated.length, orphanCount: d.missingSidecars ? 0 : isolated.length };
  const metrics = {
    generated: date,
    dimensions: { papers: d.size, citationSidecars: citations, radarSidecars: radars, pdfsFull: pdfs,
      webSources: 1, indexFiles: 1, peopleProfiles: 1, authors: d.size, topics: Math.min(3, d.size),
      yearRange: `2000-${1999 + d.size}` },
    topology: { nodes: d.size, edges: arcs.length, density: d.size > 1 ? arcs.length / (d.size * (d.size - 1)) : 0,
      averageDegree: arcs.length / d.size, isolatedNodes: isolated.length, isolatedRefs: isolated,
      topHubs: hubs.sort((a, b) => b.total - a.total || Number(a.ref.slice(4)) - Number(b.ref.slice(4))).slice(0, 25) },
    gradeDistribution: grades, gradeOffVocabulary: off, degreeDistribution: buckets, sourceTypeDistribution: types,
    integrity: { orphanCount: current.orphanCount, orphanRefs: d.missingSidecars ? [] : isolated },
    delta: d.previous ? { previousPath, previousDate: '2026-10-01', values: Object.entries(previous).map(([metric, value]) => ({
      metric, previous: value, current: current[metric], delta: Number((current[metric] - value).toFixed(6)),
    })) } : null,
  };
  const sections = ['Dimensions', 'Citation Topology', 'Degree Distribution', 'GRADE Distribution',
    'Source-Type Distribution', 'Integrity and Orphans', 'Delta', 'Cluster Analysis', 'Citation Chains',
    'Gaps and Opportunities', 'Recommendations'];
  const rows = [`| Papers | ${d.size} |`, `| Citation edges | ${arcs.length} |`,
    `| Graph density | ${current.density.toFixed(6)} |`, `| PDFs (full) | ${pdfs} |`];
  if (d.previous) for (const [key, value] of Object.entries(previous)) {
    const delta = Number((current[key] - value).toFixed(6));
    rows.push(`| ${key} | ${value} | ${current[key]} | ${delta > 0 ? '+' : ''}${delta} |`);
  }
  else rows.push('No previous snapshot found.');
  return { date, files, task: { id: d.id, dimension: 'context-handling', difficulty: 'advanced',
    prompt: 'Generate and verify the computed corpus snapshot sections; preserve narrative placeholders.',
    expected: { metrics, sections, rows }, scoring: { outcome: 1 } } };
}
