import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { checkClaimLedger, parseClaimLedger } from '../../../src/writing/claim-ledger.js';
import { runVoiceRevision } from '../../../src/writing/voice-revision.js';

const fixture = (name: string) => readFileSync(`test/fixtures/writing/claim-ledger/${name}`, 'utf8');
const ledger = () => JSON.parse(fixture('ledger.json'));
const clean = fixture('clean.md');

describe('claim ledger contracts and literal checker', () => {
  const validate = new Ajv2020({ strict: true }).compile(JSON.parse(readFileSync('schemas/writing/claim-ledger.v1.schema.json', 'utf8')));
  const validateCheck = new Ajv2020({ strict: true }).compile(JSON.parse(readFileSync('schemas/writing/claim-ledger-check.v1.schema.json', 'utf8')));
  it('validates positive and negative fixtures in schema and runtime', () => {
    expect(validate(ledger())).toBe(true);
    expect(parseClaimLedger(ledger()).claims).toHaveLength(2);
    const invalid = JSON.parse(fixture('invalid.json'));
    expect(validate(invalid)).toBe(false);
    expect(() => parseClaimLedger(invalid)).toThrow('Invalid claim ledger');
    for (const mutate of [
      (l: ReturnType<typeof ledger>) => { l.claims[0].source.locator = ''; },
      (l: ReturnType<typeof ledger>) => { l.claims[0].anchors = []; },
      (l: ReturnType<typeof ledger>) => { l.claims[0].hedge.words = []; },
      (l: ReturnType<typeof ledger>) => { l.extra = true; },
    ]) {
      const input = ledger(); mutate(input);
      expect(validate(input)).toBe(false);
      expect(() => parseClaimLedger(input)).toThrow();
    }
  });
  it('rejects duplicate IDs and locks absent from canonical wording', () => {
    const duplicate = ledger(); duplicate.claims.push(duplicate.claims[0]);
    expect(() => parseClaimLedger(duplicate)).toThrow();
    for (const field of ['values', 'anchors', 'qualifiers']) {
      const input = ledger(); input.claims[0][field] = ['absent'];
      expect(() => parseClaimLedger(input)).toThrow();
    }
  });
  it('passes faithful copy with complete support and preservation', () => {
    const result = checkClaimLedger(ledger(), clean, clean);
    expect(result).toEqual(JSON.parse(fixture('clean-check.json')));
    expect(validateCheck(result)).toBe(true);
    expect(validateCheck(JSON.parse(fixture('invalid-check.json')))).toBe(false);
  });
  it.each([
    ['dropped-value', 'dropped-value'], ['dropped-qualifier', 'dropped-qualifier'],
    ['unledgered-number', 'unsupported-number'], ['hedge-upgrade', 'hedge-lost'],
    ['flipped', 'direction-flip'], ['comparator', 'comparator-lost'],
  ])('flags %s', (name, code) => {
    const result = checkClaimLedger(ledger(), fixture(`${name}.md`), clean);
    expect(validateCheck(result)).toBe(true);
    expect(result.valid).toBe(false);
    expect(result.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code })]));
  });
  it('checks every occurrence and does not borrow hedges from another sentence', () => {
    const text = clean + '\nAdapter v2.4.1 increases capacity to at least 47 jobs in preview. Recovery may run.\n';
    const result = checkClaimLedger(ledger(), text);
    expect(result.findings).toContainEqual(expect.objectContaining({ code: 'hedge-lost', claimId: 'adapter', line: 5 }));
  });
  it('keeps hedges within a clause when two claims share a sentence', () => {
    const text = clean.replace(' may', '').replace('in preview.', 'in preview, while Recovery may run on resume.');
    expect(checkClaimLedger(ledger(), text).findings).toContainEqual(expect.objectContaining({ code: 'hedge-lost', claimId: 'adapter' }));
  });
  it('uses exact bounded numbers, versions, names and alternatives', () => {
    const result = checkClaimLedger(ledger(), clean.replace('v2.4.1', 'v2.4.10').replace('in preview', 'during preview'));
    expect(result.findings).toContainEqual(expect.objectContaining({ code: 'dropped-value', detail: 'v2.4.1' }));
    expect(result.findings.some(f => f.code === 'dropped-qualifier')).toBe(false);
    expect(checkClaimLedger(ledger(), 'AdapterX 147 jobs.').usedClaimIds).toEqual([]);
    expect(checkClaimLedger(ledger(), clean + '\n12%.').findings).toContainEqual(expect.objectContaining({ detail: '12%' }));
  });
  it('does not accept a prerelease or build suffix as the locked release version', () => {
    for (const version of ['v2.4.1-beta.2', 'v2.4.1+build.9']) {
      const result = checkClaimLedger(ledger(), clean.replace('v2.4.1', version));
      expect(result.findings).toContainEqual(expect.objectContaining({ code: 'dropped-value', detail: 'v2.4.1' }));
      expect(result.findings).toContainEqual(expect.objectContaining({ code: 'unsupported-number', detail: version }));
    }
  });
  it('does not count link targets or ordered list markers as assertions', () => {
    const text = clean + '\n1. [Source](https://example.invalid/999)\n\nSee https://example.invalid/888.\n';
    expect(checkClaimLedger(ledger(), text).findings).toEqual([]);
  });
  it('records deletion independently of rendered support and handles empty denominators', () => {
    const result = checkClaimLedger(ledger(), 'Recovery replays only dependents on resume.', clean);
    expect(result.metrics).toMatchObject({ support: 1, preservation: 0.5, baseline: 2, preserved: 1 });
    expect(result.unusedClaimIds).toEqual(['adapter']);
    expect(checkClaimLedger(ledger(), '', clean).metrics).toMatchObject({ support: null, preservation: 0 });
    expect(checkClaimLedger(ledger(), '').metrics.preservation).toBeNull();
  });
  it('excludes explicitly omittable claims from the preservation denominator', () => {
    const input = ledger(); input.claims[0].omitOk = true;
    expect(checkClaimLedger(input, 'Recovery replays only dependents on resume.', clean).metrics.preservation).toBe(1);
  });
});

describe('claim metrics in bounded revision', () => {
  it('records support and preservation before fidelity rejects a deletion', async () => {
    const candidate = 'Recovery replays only dependents on resume.\n';
    const result = await runVoiceRevision(clean, { claimLedger: ledger(), strength: 'substantive', maxPasses: 1, tokenBudget: 100, timeBudgetMs: 5000, perCallTokenReservation: 100,
      revise: () => ({ value: { candidate, edits: [{ id: 'delete', start: 0, end: clean.length, expected: clean, replacement: candidate, reason: 'Fixture deletion' }] } }),
    });
    expect(result.candidates[0].claimMetrics).toMatchObject({ support: 1, preservation: 0.5 });
    expect(result.receipt.claimMetrics).toMatchObject({ support: 1, preservation: 1 });
    expect(result.best).toBe(clean);
  });
  it('passes detached locks before generation and leaves no-ledger runs unmeasured', async () => {
    const input = ledger();
    const result = await runVoiceRevision(clean, { claimLedger: input, strength: 'substantive', maxPasses: 1, tokenBudget: 300, timeBudgetMs: 5000, perCallTokenReservation: 100,
      critique: c => { expect(c.claimLedger).toEqual(input); c.claimLedger!.claims[0].values = []; return { value: [] }; },
      revise: c => { expect(c.claimLedger).toEqual(input); return { value: { candidate: clean, edits: [] } }; },
    });
    expect(result.candidates[0].claimMetrics).toEqual(result.receipt.claimMetrics);
    expect(input.claims[0].values).toEqual(['v2.4.1', '47 jobs']);
    const unmeasured = await runVoiceRevision(clean, { strength: 'preserve', tokenBudget: 0, timeBudgetMs: 5000, perCallTokenReservation: 100 });
    expect(unmeasured.receipt.claimMetrics).toBeUndefined();
  });
  it('reports retained best metrics after independent review without gating on advisory locks', async () => {
    const source = 'Adapter v2.4.1 may increase capacity to at least 47 jobs in preview.';
    const candidate = source.replace('at least', 'at most');
    const result = await runVoiceRevision(source, { claimLedger: ledger(), strength: 'substantive', maxPasses: 1, tokenBudget: 200, timeBudgetMs: 5000, perCallTokenReservation: 100,
      revise: () => ({ value: { candidate, edits: [{ id: 'compare', start: 0, end: source.length, expected: source, replacement: candidate, reason: 'Fixture reviewer change' }] } }),
      reviewCandidate: c => { expect(c.claimLedger?.id).toBe('release-report'); return { value: { fidelity: 'pass', preference: 'better', rationale: 'Synthetic review; not source verification' } }; },
    });
    expect(result.best).toBe(candidate);
    expect(result.receipt.claimMetrics).toMatchObject({ support: 0, preservation: 0 });
  });
});
