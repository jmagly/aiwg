// Shared campaign prose and one distinct declared physical line per campaign.
import { maskProse } from './prose-mask.js';
import { proseParagraphs, words, type ProseSentence } from './structural-patterns.js';
import type { WritingDocument } from './campaign-patterns.js';

export interface CampaignSentence extends ProseSentence { line: number }
export interface PreparedCampaignDocument extends WritingDocument {
  sentences: CampaignSentence[];
  declaredRepeatLines: number[];
  extras: CampaignSentence[];
}
const marker = /^\s*<!--\s*voice:allow-repeat\s*-->\s*$/;

/** Sorted IDs make the honoured first distinct line independent of argument order. */
export function prepareCampaign(documents: WritingDocument[]): PreparedCampaignDocument[] {
  const seen = new Set<string>();
  let honoured: string | undefined;
  return [...documents].sort((a, b) => a.id.localeCompare(b.id)).map(document => {
    if (seen.has(document.id)) throw new Error(`Duplicate document ID: ${document.id}`);
    seen.add(document.id);
    const lines = document.content.split('\n');
    const starts: number[] = [];
    let offset = 0;
    for (const line of lines) { starts.push(offset); offset += line.length + 1; }
    const prose = maskProse(document.content);
    const extract = (text: string): CampaignSentence[] => proseParagraphs(text).flatMap(p => p.sentences).map(s => ({
      ...s, line: document.content.slice(0, s.start).split('\n').length,
    }));
    const sentences = extract(prose);
    const declared = new Set<number>();
    for (let i = 0; i < lines.length; i++) {
      if (!marker.test(lines[i])) continue;
      // Replacing only this comment with a probe distinguishes live markers from
      // examples in fences, frontmatter, indentation and enclosing comments.
      const at = starts[i] + lines[i].indexOf('<');
      const probe = document.content.slice(0, at) + 'voiceallowrepeat' + document.content.slice(at + 16);
      if (maskProse(probe).slice(at, at + 16) !== 'voiceallowrepeat') continue;
      let next = i + 1;
      while (next < lines.length && !lines[next].trim()) next++;
      if (next < lines.length && !marker.test(lines[next])) declared.add(next + 1);
    }
    const declaredRepeatLines: number[] = [];
    const extras: CampaignSentence[] = [];
    for (const line of declared) {
      const own = sentences.filter(s => s.line === line);
      if (!own.length) continue;
      // Normalize whitespace/case but preserve numbers and the entire line.
      const key = words(lines[line - 1]).join(' ');
      honoured ??= key;
      if (key === honoured) declaredRepeatLines.push(line);
      else extras.push(own[0]);
    }
    // Mask the physical line before segmenting again: an unpunctuated notice
    // must not exempt the next wrapped line along with its sentence.
    const remaining = maskProse(prose, declaredRepeatLines.map(line => ({
      start: starts[line - 1], end: starts[line] ?? prose.length, context: 'code' as const,
    })));
    return { ...document, sentences: extract(remaining), declaredRepeatLines, extras };
  });
}
