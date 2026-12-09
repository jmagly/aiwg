// Compile the shared dated audit; frequency markers can never become cut-tier rules.
import { z } from 'zod';
import type { CurrentPatternFinding } from './current-patterns.js';

const evidence = z.array(z.string().regex(/^(REF-[0-9]+|house style)$/)).min(1);
const auditSchema = z.object({
  schemaVersion: z.literal(1), kind: z.literal('frequency-audit'),
  reviewed: z.string().date(), nextReview: z.string().date(), refresh: z.literal('quarterly'),
  baseline: z.string().min(1), evidence, advisoryOnly: z.literal(true),
  paragraphMinHits: z.number().int().min(2), fileMinHits: z.number().int().min(4),
  sets: z.array(z.object({
    name: z.string().min(1), tier: z.enum(['check', 'watch']),
    words: z.array(z.string().min(1)).min(1), evidence,
  }).strict()).min(1),
}).strict();

/** Reject unsafe tiers at the loader boundary, even if catalogue JSON is edited. */
export function parseLexicalAudit(value: unknown) {
  return auditSchema.parse(value);
}

/** Input is already masked prose. Returned offsets still index the source document. */
export function createLexicalScanner(value: unknown): (prose: string) => CurrentPatternFinding[] {
  const audit = parseLexicalAudit(value);
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sets = audit.sets.map(set => ({ ...set,
    regex: new RegExp(`\\b(?:${set.words.map(escape).join('|')})\\b`, 'gi'),
  }));
  return prose => {
    const paragraphs = [...prose.matchAll(/\S[^\n]*(?:\n(?!\s*\n)[^\n]+)*/g)];
    const clusters = paragraphs.flatMap(p => {
      const hits = sets.flatMap(set => [...p[0].matchAll(set.regex)].map(m => ({
        start: p.index! + m.index!, end: p.index! + m.index! + m[0].length, tier: set.tier,
      }))).sort((a, b) => a.start - b.start);
      return hits.length ? [{ ...hits[0], hits: hits.length,
        tier: hits.some(h => h.tier === 'check') ? 'check' as const : 'watch' as const }] : [];
    });
    const total = clusters.reduce((sum, p) => sum + p.hits, 0);
    return clusters.filter(p => p.hits >= audit.paragraphMinHits || total >= audit.fileMinHits).map(p => ({
      ruleId: 'lexical-cluster', tier: p.tier, start: p.start, end: p.end,
      explanation: 'Dated lexical markers cluster in this prose.',
      suggestion: 'Replace vague markers with the specific action or fact.',
    }));
  };
}
