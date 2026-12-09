// Opt-in English lexical trajectory tags; no model calls or quality judgments.
import { maskProse } from './prose-mask.js';
import { proseParagraphs, type ProseSentence } from './structural-patterns.js';
import type { WritingDocument } from './campaign-patterns.js';

export type ArcType = 'rags-to-riches' | 'tragedy' | 'man-in-a-hole' | 'icarus' | 'cinderella' | 'oedipus' | 'unknown';
export interface ArcTag {
  documentId: string; method: 'lexical-heuristic'; type: ArcType;
  setbackPosition: number | null; evidenceSentences: number;
}
export interface ArcSummary {
  taggedDocuments: number; dominantArc: Exclude<ArcType, 'unknown'> | null;
  dominantShare: number | null; threshold: number; flagged: boolean;
}
const positive = new Set('happy joyful hope hopeful safe strong won win succeeded success recovered saved relieved relief gained regained loved fortunate'.split(' '));
const negative = new Set('sad afraid lost alone failed failure trapped hurt grief despair hopeless danger defeated broke ruined abandoned'.split(' '));

export function tagNarrativeArc(document: WritingDocument, prose?: ProseSentence[]): ArcTag {
  const sentences = prose ?? proseParagraphs(maskProse(document.content)).flatMap(p => p.sentences);
  const evidence: Array<{ value: number; position: number }> = [];
  sentences.forEach((s, index) => {
    let value = 0;
    s.tokens.forEach((word, i) => {
      const polarity = positive.has(word) ? 1 : negative.has(word) ? -1 : 0;
      const negated = s.tokens.slice(Math.max(0, i - 2), i).some(w => ['not', 'never', 'no'].includes(w));
      value += negated ? -polarity : polarity;
    });
    if (value) evidence.push({ value: Math.sign(value), position: sentences.length > 1 ? index / (sentences.length - 1) : 0 });
  });
  const levels = evidence.map(e => e.value).filter((v, i, all) => !i || v !== all[i - 1]);
  const signature = levels.join(',');
  const types: Record<string, ArcType> = {
    '-1,1': 'rags-to-riches', '1,-1': 'tragedy', '1,-1,1': 'man-in-a-hole',
    '-1,1,-1': 'icarus', '-1,1,-1,1': 'cinderella', '1,-1,1,-1': 'oedipus',
  };
  const type = evidence.length >= 3 ? types[signature] ?? 'unknown' : 'unknown';
  return { documentId: document.id, method: 'lexical-heuristic', type,
    setbackPosition: type === 'unknown' ? null : evidence.find(e => e.value < 0)?.position ?? null,
    evidenceSentences: evidence.length };
}

/** Three tagged narratives and a strict majority of at least 70% are needed. */
export function summarizeArcs(tags: ArcTag[]): ArcSummary {
  const counts = new Map<Exclude<ArcType, 'unknown'>, number>();
  for (const tag of tags) if (tag.type !== 'unknown') counts.set(tag.type, (counts.get(tag.type) ?? 0) + 1);
  const taggedDocuments = [...counts.values()].reduce((a, b) => a + b, 0);
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  const dominantShare = top ? top[1] / taggedDocuments : null;
  return { taggedDocuments, dominantArc: top?.[0] ?? null, dominantShare, threshold: 0.7,
    flagged: taggedDocuments >= 3 && dominantShare !== null && dominantShare >= 0.7 };
}
