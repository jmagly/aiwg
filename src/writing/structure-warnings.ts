// Conservative editorial structure signals; never scores or publication requirements.
import type { ContextualDiagnostic, DiagnosticOptions } from './contextual-diagnostics.js';
import { maskProse } from './prose-mask.js';
import { proseParagraphs, stopWords, words } from './structural-patterns.js';

const SUBORDINATORS = /\b(?:that|which|who|whom|whose|because|although|though|whereas|unless|whether|if|while|when|where|until)\b/gi;
const LINK_START = /^(?:however|but|so|then|also|and|or|yet|still|because|therefore|instead|next|first|second|third|finally|meanwhile|for (?:example|instance)|that is|in practice|as a result|in addition|on the other hand|otherwise|likewise|similarly|this|that|these|those|it|they|such|both|here|there)\b/i;
const PREVIEW = /\b(?:(?:two|three|four|five|six|seven|eight|nine|ten|\d+) (?:things|steps|points|reasons|changes|decisions|ways|rules|parts|options|checks|fixes)|step \d+|in this (?:post|piece|article|guide)|the key (?:points?|changes?))\b/i;
const RULES = {
  'deep-nesting': ['At least three subordinate markers in a sentence of 25 or more words; this approximates clause load, not syntactic depth.', 'Review clause relationships and consider separating claims while preserving conditions and qualifiers.'],
  'long-unsigned': ['More than 600 prose words without headings, three numbered items or a preview of key points.', 'Consider a preview, numbered key points or headings that name the subjects; preserve the content.'],
  'paragraph-link-gap': ['Adjacent substantial paragraphs share no content-word stem or opening connective; lexical overlap is only a proxy for coherence.', 'Explain how this paragraph follows from the previous one, or retain a deliberate topic change.'],
  'answer-not-front-loaded': ['Low confidence: recurring terms in later paragraphs are absent from the opening; this may indicate a delayed main claim.', 'Check whether the opening states the main answer. Retain a deliberate narrative opening when it serves the reader.'],
} as const;

type RuleId = keyof typeof RULES;
const stems = (text: string) => new Set(words(text).filter(w => w.length >= 4 && !/^\d/.test(w) && !stopWords.has(w)).map(w => w.slice(0, 5)));

/** Read only structural markup; code, front matter, comments and quotes cannot signal sections. */
function signposts(content: string): { headings: number[]; numbered: number } {
  const lines = [...content.matchAll(/[^\n]*(?:\n|$)/g)].filter(m => m[0]);
  const headings: number[] = [];
  let numbered = 0, fence = '', frontMatter = /^(?:\uFEFF)?---\s*$/.test(lines[0]?.[0] ?? ''), comment = false;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i][0];
    if (frontMatter) { if (i && /^(?:---|\.\.\.)\s*$/.test(line)) frontMatter = false; continue; }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    if (comment) {
      const end = line.indexOf('-->');
      if (end < 0) continue;
      line = line.slice(end + 3); comment = false;
    }
    line = line.replace(/<!--[\s\S]*?(?:-->|$)/g, text => { if (!text.endsWith('-->')) comment = true; return ''; });
    if (comment || /^(?: {4}|\t)|^ {0,3}>/.test(line)) continue;
    if (/^ {0,3}#{1,6}\s+\S/.test(line)
      || (line.trim() && /^ {0,3}(?:=+|-+)\s*$/.test(lines[i + 1]?.[0] ?? ''))) headings.push(lines[i].index!);
    if (/^ {0,3}\d+[.)]\s+\S/.test(line)) numbered++;
  }
  return { headings, numbered };
}

/** New warnings reuse the contextual span/exception contract, isolated from legacy scoring. */
export function structureWarnings(content: string, options: DiagnosticOptions, contentHash: string): ContextualDiagnostic[] {
  const protectedContent = maskProse(content, (options.contexts ?? []).filter(c => c.context !== 'prose').map(c => ({ ...c, context: 'code' as const })));
  const prose = maskProse(protectedContent);
  const paragraphs = proseParagraphs(prose);
  const markup = signposts(protectedContent);
  const findings: ContextualDiagnostic[] = [];
  const add = (ruleId: RuleId, start: number, end: number) => {
    // Overrides may disable an advisory, but cannot promote it to a user requirement.
    const override = [...(options.rules ?? []), ...(options.overrides ?? [])].filter(r => r.id === ruleId).at(-1);
    if (override?.enabled === false) return;
    const exception = options.exceptions?.find(e => e.ruleId === ruleId && e.contentHash === contentHash && e.start === start && e.end === end);
    const [explanation, suggestion] = RULES[ruleId];
    findings.push({ id: `${ruleId}:${start}:${end}`, ruleId, start, end, text: content.slice(start, end), context: 'prose',
      explanation, suggestion, authority: 'advisory', tier: 'watch',
      confidence: { kind: 'heuristic', calibrated: false, ...(ruleId === 'answer-not-front-loaded' ? { level: 'low' as const } : {}) },
      resolution: exception ? 'retained' : 'review', ...(exception ? { reason: exception.reason } : {}) });
  };
  for (const p of paragraphs) for (const s of p.sentences) {
    if (s.tokens.length >= 25 && (s.text.match(SUBORDINATORS) ?? []).length >= 3) add('deep-nesting', s.start, s.end);
  }
  const first = paragraphs[0]?.sentences[0];
  const proseWords = paragraphs.reduce((count, p) => count + p.sentences.reduce((n, s) => n + s.tokens.length, 0), 0);
  if (first && proseWords > 600 && !markup.headings.length && markup.numbered < 3
    && !PREVIEW.test(prose) && !(/\bfirst\b/i.test(prose) && /\bsecond\b/i.test(prose))) {
    add('long-unsigned', first.start, Math.min(first.end, first.start + 60));
  }
  const substantial = paragraphs.filter(p => p.sentences.reduce((n, s) => n + s.tokens.length, 0) >= 20);
  if (substantial.length >= 3) {
    const eligible = new Set(substantial);
    for (let i = 1; i < paragraphs.length; i++) {
      const prev = paragraphs[i - 1], cur = paragraphs[i];
      if (!eligible.has(prev) || !eligible.has(cur) || markup.headings.some(h => h >= prev.end && h < cur.start)) continue;
      if (LINK_START.test(cur.sentences[0].text)) continue;
      const before = stems(prose.slice(prev.start, prev.end));
      if ([...stems(prose.slice(cur.start, cur.end))].some(w => before.has(w))) continue;
      add('paragraph-link-gap', cur.sentences[0].start, cur.sentences[0].end);
    }
    // Recurring later terms are a topic proxy, never a semantic assertion about the main claim.
    // Require the actual opening paragraph to be substantial, and at least two later paragraphs.
    if (eligible.has(paragraphs[0])) {
      const later = new Map<string, number>();
      for (const p of substantial.slice(1)) for (const w of stems(prose.slice(p.start, p.end))) later.set(w, (later.get(w) ?? 0) + 1);
      const recurring = [...later].filter(([, count]) => count >= 2).map(([w]) => w);
      const opening = stems(prose.slice(paragraphs[0].start, paragraphs[0].end));
      if (recurring.length >= 3 && !recurring.some(w => opening.has(w))) add('answer-not-front-loaded', first.start, paragraphs[0].sentences.at(-1)!.end);
    }
  }
  return findings;
}
