// Reconcile contained trigger phrases with the lexical scorer's existing token credits.
import type { LexicalMatchDiagnostic } from './query-engine-scoring.js';

export function discountRepeatedTriggerCredit(
  matches: LexicalMatchDiagnostic[],
  overlapCredits: ReadonlyMap<string, number>,
  tokenWeight: (tokens: string[]) => number = () => 1,
): number {
  const phrases = matches.filter(match => match.field === 'trigger'
    && match.match === 'contained-phrase' && match.matched_tokens?.length);
  if (!phrases.length) return 0;
  const credited = new Map([...overlapCredits].map(([token, credit]) => [token, credit * tokenWeight([token])]));
  const weight = (match: LexicalMatchDiagnostic) => match.contribution
    / match.matched_tokens!.reduce((sum, token) => sum + tokenWeight([token]), 0);
  // Trigger aliases are alternate wording, not independent votes for the same token.
  phrases.sort((left, right) => weight(right) - weight(left));
  let discount = 0;
  for (const match of phrases) {
    const perToken = weight(match);
    const contribution = match.matched_tokens!.reduce((sum, token) => {
      const previous = credited.get(token) ?? 0;
      const current = perToken * tokenWeight([token]);
      credited.set(token, Math.max(previous, current));
      return sum + Math.max(0, current - previous);
    }, 0);
    discount += match.contribution - contribution;
    match.contribution = contribution;
  }
  return discount;
}
