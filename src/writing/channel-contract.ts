import { z } from 'zod';
import { integer } from '../schema/zod-validation.mjs';
import type { ChannelConstraints } from './channel-packs.js';

const literal = z.string().regex(/\S/u);
/** Matches schemas/artifacts/writing/channel-constraints.v1.schema.json. No implicit platform limits. */
export const channelConstraintsSchema = z.strictObject({
  maxCharacters: integer().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  destination: z.enum(['telegram', 'discord', 'other']).optional(),
  cta: literal.optional(),
  requiredLiterals: z.array(literal).optional(),
  forbiddenLiterals: z.array(literal).optional(),
  onFailure: z.enum(['unaltered', 'fail']).optional(),
  /** Exact action and support limitation must each occur once in the same paragraph. */
  limitationPlacements: z.array(z.strictObject({ action: literal, limitation: literal })).optional(),
}).superRefine((c, ctx) => {
  if ((c.destination === 'telegram' || c.destination === 'discord') && !c.cta) {
    ctx.addIssue({ code: 'custom', message: 'Chat announcements require one explicit CTA' });
  }
});
export interface ChannelCheck { valid: boolean; issues: string[]; characters: number; unit: 'unicode-code-points' }

export function parseChannelConstraints(value: unknown): ChannelConstraints {
  const parsed = channelConstraintsSchema.safeParse(value);
  if (!parsed.success) throw new Error('Invalid channel constraints: budget, destination, policy, nonempty literals and chat CTA are required as applicable.');
  return parsed.data;
}

/** Include overlapping matches; diagnostics never disclose caller literals. */
function occurrences(text: string, value: string): number {
  if (!value) return 0;
  let count = 0;
  for (let offset = text.indexOf(value); offset !== -1; offset = text.indexOf(value, offset + 1)) count++;
  return count;
}

/** Mechanical checks only. A paragraph is delimited by a blank line, including CRLF. */
export function checkChannelConstraints(text: string, c: ChannelConstraints): ChannelCheck {
  const issues: string[] = [];
  const characters = [...text].length;
  if (c.maxCharacters !== undefined && characters > c.maxCharacters) issues.push('character-limit');
  if (c.cta && occurrences(text, c.cta) !== 1) issues.push('cta-must-occur-once');
  if (c.requiredLiterals?.some(value => !text.includes(value))) issues.push('required-literal');
  if (c.forbiddenLiterals?.some(value => text.includes(value))) issues.push('forbidden-literal');
  const paragraphs = text.split(/\r?\n[\t ]*\r?\n/u);
  if (c.limitationPlacements?.some(({ action, limitation }) =>
    occurrences(text, action) !== 1 || occurrences(text, limitation) !== 1
    || !paragraphs.some(p => p.includes(action) && p.includes(limitation)))) issues.push('limitation-placement');
  return { valid: issues.length === 0, issues, characters, unit: 'unicode-code-points' };
}

/** Placements are explicit protected literals too; absent wording is never fabricated. */
export function channelProtectedLiterals(c: ChannelConstraints): string[] {
  return [...new Set([
    ...(c.requiredLiterals ?? []), ...(c.cta ? [c.cta] : []),
    ...(c.limitationPlacements ?? []).flatMap(p => [p.action, p.limitation]),
  ])];
}
