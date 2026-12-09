import { z } from 'zod';

const text = z.string().min(1).regex(/\S/);
const matcher = z.union([text, z.array(text).min(1)]);
const claim = z.strictObject({
  id: text.regex(/^[a-z0-9][a-z0-9-]*$/), text,
  anchors: z.array(matcher).min(1), values: z.array(matcher), qualifiers: z.array(matcher),
  comparator: z.enum(['eq', 'gt', 'gte', 'lt', 'lte', 'approx', 'only', 'none']).optional(),
  direction: z.enum(['increase', 'decrease', 'none']).optional(),
  directionTerms: z.strictObject({ increase: z.array(text).min(1).optional(), decrease: z.array(text).min(1).optional() }).optional(),
  source: z.strictObject({ path: text.optional(), url: text.optional(), ref: text.optional(), locator: text }),
  hedge: z.strictObject({ text, words: z.array(text).min(1).optional() }).optional(),
  omitOk: z.boolean().optional(),
});
export const claimLedgerSchema = z.strictObject({
  schemaVersion: z.literal(1), id: text, allowedNumbers: z.array(text).optional(), claims: z.array(claim).min(1),
});
export type ClaimLedger = z.infer<typeof claimLedgerSchema>;
type Matcher = z.infer<typeof matcher>;
const normalize = (value: string) => value.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
const alternatives = (value: Matcher) => typeof value === 'string' ? [value] : value;
function contains(haystack: string, needle: string): boolean {
  const term = normalize(needle).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const suffix = /\d$/.test(normalize(needle)) ? '(?![-+][\\p{L}\\p{N}])' : '';
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?<!\\d[.,/-])${term}(?![\\p{L}\\p{N}_])(?![.,/-]\\d)${suffix}`, 'u').test(normalize(haystack));
}
const matches = (haystack: string, value: Matcher) => alternatives(value).some(term => contains(haystack, term));

/** Detached, strict input; errors omit the supplied source text. No sources are retrieved. */
export function parseClaimLedger(input: unknown): ClaimLedger {
  const parsed = claimLedgerSchema.safeParse(input);
  if (!parsed.success) throw new Error('Invalid claim ledger shape; source text is omitted.');
  const ledger = parsed.data;
  if (new Set(ledger.claims.map(c => c.id)).size !== ledger.claims.length) throw new Error('Invalid claim ledger: duplicate IDs.');
  for (const c of ledger.claims) {
    if (!(c.source.path || c.source.url) || [...c.anchors, ...c.values, ...c.qualifiers].some(m => !matches(c.text, m)) || (c.hedge && !matches(c.text, c.hedge.words ?? c.hedge.text))) throw new Error('Invalid claim ledger: locks or provenance require review.');
  }
  return ledger;
}

export interface ClaimMetrics {
  /** Literal intact used claims / used claims. Null when none are used. */
  support: number | null;
  /** Intact baseline claims still rendered / non-omittable baseline claims used. */
  preservation: number | null;
  used: number; supported: number; baseline: number; preserved: number;
}
export type ClaimFindingCode = 'dropped-value' | 'dropped-qualifier' | 'direction-flip' | 'direction-lost' | 'comparator-lost' | 'hedge-lost' | 'unsupported-number';
export interface ClaimFinding { code: ClaimFindingCode; line: number; claimId?: string; detail: string }
export interface ClaimLedgerCheck {
  schemaVersion: 1; ledgerId: string; valid: boolean; advisory: true;
  method: 'literal-claim-lock-v1'; sourceVerification: 'not-performed';
  usedClaimIds: string[]; unusedClaimIds: string[]; findings: ClaimFinding[]; metrics: ClaimMetrics;
}
const directions = {
  increase: ['up', 'raised', 'raise', 'higher', 'more', 'increase', 'increases', 'increased', 'grows', 'grow', 'added'],
  decrease: ['down', 'lowered', 'lower', 'fewer', 'less', 'decrease', 'decreases', 'decreased', 'drops', 'drop', 'removed'],
};
const comparators = {
  eq: ['exactly', 'equal', 'equals'], gt: ['more than', 'greater than', 'over', 'above'],
  gte: ['at least', 'no fewer than', 'minimum'], lt: ['less than', 'fewer than', 'under', 'below'],
  lte: ['at most', 'no more than', 'maximum'], approx: ['about', 'approximately', 'roughly', 'around'],
  only: ['only'], none: ['no', 'none', 'never', 'not'],
};
function units(source: string): Array<{ text: string; line: number }> {
  // Sentences keep hedges local. Decimal/version dots do not end a unit.
  // A physical line is also a boundary: ambiguous wrapping requires editorial review.
  return source.split(/\r?\n/).flatMap((line, index) => {
    const prose = line.replace(/\]\([^)]*\)/g, '](_)').replace(/https?:\/\/\S+/g, ' ').replace(/^\s*\d+[.)]\s+/, '');
    return prose.split(/(?<=[.!?;])\s+(?=[^\d])|,\s+(?:while|whereas|but|and)\s+/iu).filter(t => t.trim()).map(text => ({ text, line: index + 1 }));
  });
}
const numbers = (source: string): string[] => [...source.matchAll(/(?<![\p{L}\p{N}_])v?\d+(?:[.,/-]\d+)*(?:-[a-z][a-z\d]*(?:[.-][a-z\d]+)*)?(?:\+[a-z\d]+(?:[.-][a-z\d]+)*)?(?:%|\b)/giu)].map(m => m[0].toLowerCase());
const label = (value: Matcher) => alternatives(value).join(' | ');

/** Literal heuristics, never truth/entailment scores. Inspect every use, not just the best one. */
export function checkClaimLedger(input: unknown, rendered: string, original?: string): ClaimLedgerCheck {
  const ledger = parseClaimLedger(input);
  const inspect = (source: string) => {
    const findings: ClaimFinding[] = [];
    const used = new Set<string>(), intact = new Set<string>();
    const copyUnits = units(source);
    for (const c of ledger.claims) {
      const occurrences = copyUnits.filter(u => c.anchors.some(a => matches(u.text, a)));
      if (!occurrences.length) continue;
      used.add(c.id);
      const start = findings.length;
      for (const u of occurrences) {
        const report = (code: ClaimFindingCode, detail: string) => findings.push({ code, line: u.line, claimId: c.id, detail });
        for (const v of c.values) if (!matches(u.text, v)) report('dropped-value', label(v));
        for (const q of c.qualifiers) if (!matches(u.text, q)) report('dropped-qualifier', label(q));
        if (c.hedge && !matches(u.text, c.hedge.words ?? c.hedge.text)) report('hedge-lost', c.hedge.text);
        if (c.direction && c.direction !== 'none') {
          const opposite = c.direction === 'increase' ? 'decrease' : 'increase';
          const same = matches(u.text, c.directionTerms?.[c.direction] ?? directions[c.direction]);
          const flipped = matches(u.text, c.directionTerms?.[opposite] ?? directions[opposite]);
          if (flipped) report('direction-flip', c.direction);
          else if (!same) report('direction-lost', c.direction);
        }
        // Equality can be stated as an unmarked literal; non-equality requires its comparator.
        if (c.comparator && c.comparator !== 'eq' && !matches(u.text, comparators[c.comparator])) report('comparator-lost', c.comparator);
      }
      if (findings.length === start) intact.add(c.id);
    }
    const known = new Set([
      ...(ledger.allowedNumbers ?? []).flatMap(numbers),
      ...ledger.claims.flatMap(c => c.values.flatMap(v => alternatives(v).flatMap(numbers))),
    ]);
    for (const u of copyUnits) for (const token of numbers(u.text)) if (!known.has(token)) findings.push({ code: 'unsupported-number', line: u.line, detail: token });
    return { findings: findings.sort((a, b) => a.line - b.line), used, intact };
  };
  const current = inspect(rendered);
  const baselineUsed = original === undefined ? new Set<string>() : inspect(original).used;
  const baseline = ledger.claims.filter(c => !c.omitOk && baselineUsed.has(c.id)).map(c => c.id);
  function ratio(n: number, d: number) { return d ? n / d : null; }
  const preserved = baseline.filter(id => current.intact.has(id)).length;
  return {
    schemaVersion: 1, ledgerId: ledger.id, valid: current.findings.length === 0, advisory: true,
    method: 'literal-claim-lock-v1', sourceVerification: 'not-performed',
    usedClaimIds: [...current.used], unusedClaimIds: ledger.claims.filter(c => !current.used.has(c.id)).map(c => c.id), findings: current.findings,
    metrics: { support: ratio(current.intact.size, current.used.size), preservation: ratio(preserved, baseline.length), used: current.used.size, supported: current.intact.size, baseline: baseline.length, preserved },
  };
}
