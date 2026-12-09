// Pool-level advisory signal over equal sentence prefixes (REF-6137, REF-6138).
import { prepareCampaign, type PreparedCampaignDocument } from './campaign-prose.js';
import { stopWords, type ProseSentence } from './structural-patterns.js';
import { tagNarrativeArc, summarizeArcs, type ArcTag, type ArcSummary } from './arc-tagging.js';
import { checkCampaignSize, type WritingDocument } from './campaign-patterns.js';

interface Components { openingWords: number | null; sentenceSkeletons: number | null; lexicalOverlap: number | null }
export interface BatchSamenessSummary {
  schemaVersion: 1; advisory: true; method: 'equal-prefix-jaccard';
  minimumSentences: 5; maximumSentences: 12; documentCount: number; eligibleDocuments: number;
  pairs: number; score: number | null; components: Components; threshold: number; flagged: boolean;
}
export interface DocumentSameness {
  documentId: string; score: number | null; pairs: number;
  declaredRepeatLines: number[]; extraDeclaredRepeatLines: number[]; arcTag: ArcTag | null;
}
export interface BatchSamenessReport { summary: BatchSamenessSummary; documents: DocumentSameness[]; arcSummary: ArcSummary | null }
const MIN_SENTENCES = 5;
const MAX_SENTENCES = 12;
const THRESHOLD = 0.2;
const keys = ['openingWords', 'sentenceSkeletons', 'lexicalOverlap'] as const;

function features(sentences: ProseSentence[], count: number): Record<typeof keys[number], Set<string>> {
  const openingWords = new Set<string>(), sentenceSkeletons = new Set<string>(), lexicalOverlap = new Set<string>();
  for (const s of sentences.slice(0, count)) {
    const tokens = s.tokens.map(t => /^\d+(?:[.-]\d+)*$/.test(t) ? 'num' : t);
    if (tokens.length >= 3 && tokens.slice(0, 2).some(w => !stopWords.has(w))) openingWords.add(tokens.slice(0, 2).join(' '));
    const skeleton = tokens.slice(0, 4).map(w => stopWords.has(w) ? w : '_');
    const functions = skeleton.filter(w => w !== '_').length;
    if (skeleton.length === 4 && functions >= 2 && functions < 4) sentenceSkeletons.add(skeleton.join(' '));
    // Equal per-sentence token budgets prevent a verbose sentence dominating overlap.
    for (const token of tokens.slice(0, 24)) if (!stopWords.has(token)) lexicalOverlap.add(token);
  }
  return { openingWords, sentenceSkeletons, lexicalOverlap };
}
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0;
  let intersection = 0;
  for (const item of a) if (b.has(item)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

export function analyzeBatchSameness(documents: WritingDocument[], options: { arcs?: boolean } = {}): BatchSamenessReport {
  checkCampaignSize(documents.length);
  const prepared = prepareCampaign(documents);
  const sums = new Map(prepared.map(d => [d.id, { score: 0, pairs: 0 }]));
  const totals = { openingWords: 0, sentenceSkeletons: 0, lexicalOverlap: 0 };
  let pairs = 0, total = 0;
  for (let i = 0; i < prepared.length; i++) for (let j = i + 1; j < prepared.length; j++) {
    const a = prepared[i], b = prepared[j];
    const count = Math.min(a.sentences.length, b.sentences.length, MAX_SENTENCES);
    if (count < MIN_SENTENCES) continue;
    const fa = features(a.sentences, count), fb = features(b.sentences, count);
    let score = 0;
    for (const key of keys) { const value = jaccard(fa[key], fb[key]); totals[key] += value; score += value / keys.length; }
    pairs++; total += score;
    for (const d of [a, b]) { const own = sums.get(d.id)!; own.score += score; own.pairs++; }
  }
  const eligibleDocuments = prepared.filter(d => d.sentences.length >= MIN_SENTENCES).length;
  const score = pairs ? total / pairs : null;
  const ownReport = (d: PreparedCampaignDocument): DocumentSameness => {
    const own = sums.get(d.id)!;
    return { documentId: d.id, score: own.pairs ? own.score / own.pairs : null, pairs: own.pairs,
      declaredRepeatLines: d.declaredRepeatLines, extraDeclaredRepeatLines: d.extras.map(s => s.line),
      arcTag: options.arcs ? tagNarrativeArc(d, d.sentences) : null };
  };
  const reports = prepared.map(ownReport);
  return {
    summary: { schemaVersion: 1, advisory: true, method: 'equal-prefix-jaccard', minimumSentences: MIN_SENTENCES,
      maximumSentences: MAX_SENTENCES, documentCount: documents.length, eligibleDocuments, pairs, score,
      components: { openingWords: pairs ? totals.openingWords / pairs : null,
        sentenceSkeletons: pairs ? totals.sentenceSkeletons / pairs : null, lexicalOverlap: pairs ? totals.lexicalOverlap / pairs : null },
      threshold: THRESHOLD, flagged: eligibleDocuments >= 3 && score !== null && score >= THRESHOLD },
    documents: reports, arcSummary: options.arcs ? summarizeArcs(reports.map(d => d.arcTag!)) : null,
  };
}

export function renderBatchSameness(report: BatchSamenessReport): string[] {
  const { summary: s } = report;
  const value = (n: number | null) => n === null ? 'insufficient prose' : n.toFixed(3);
  const lines = [`[advisory] batch sameness: ${value(s.score)}; ${s.pairs} pairs; ${s.eligibleDocuments}/${s.documentCount} eligible documents${s.flagged ? '; review shared forms' : ''}`,
    `  opening words ${value(s.components.openingWords)}; sentence skeletons ${value(s.components.sentenceSkeletons)}; lexical overlap ${value(s.components.lexicalOverlap)}`];
  if (report.arcSummary) {
    const arcs = report.arcSummary;
    lines.push(`[advisory] narrative arcs (lexical-heuristic): ${arcs.taggedDocuments} tagged${arcs.flagged ? `; dominant-arc ${arcs.dominantArc} (${value(arcs.dominantShare)})` : '; no dominant-arc flag'}`);
    for (const d of report.documents) lines.push(`  ${d.documentId}: ${d.arcTag!.type}; setback position ${value(d.arcTag!.setbackPosition)}`);
  }
  return lines;
}
