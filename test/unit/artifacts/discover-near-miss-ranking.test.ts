// Guard domain-noun ranking and prevent repeated trigger evidence from saturating scores.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchedFieldTokens, scoreEntryDetailed, tokenize } from '../../../src/artifacts/query-engine-scoring.js';
import type { MetadataEntry } from '../../../src/artifacts/types.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../fixtures/artifacts/discovery-near-miss-ranking.json', import.meta.url), 'utf8'));
const entry = (fields: Partial<MetadataEntry>): MetadataEntry => ({
  path: `skills/${fields.name}/SKILL.md`, type: 'skill', title: '', summary: '', tags: [],
  phase: '', created: '', updated: '', checksum: '', dependencies: [], dependents: [], ...fields,
});

describe('prefix-sharing domain nouns (#4546)', () => {
  it.each(fixture.cases)('keeps $noun distinct from $nearMiss and ranks the matching flow first', ({ noun, nearMiss }) => {
    expect(tokenize(noun)).not.toEqual(tokenize(nearMiss));
    expect(matchedFieldTokens(tokenize(noun), nearMiss)).toEqual([]);
    const owner = entry(fixture.owner);
    const competitor = entry({ ...fixture.competitor, name: nearMiss, title: nearMiss });
    for (const relaxOverlap of [false, true]) {
      for (const suffix of ['', ` for the ${noun} flow`]) {
        const query = `prepare a design handoff${suffix}`;
        const relevant = scoreEntryDetailed(owner, query, { relaxOverlap });
        const incidental = scoreEntryDetailed(competitor, query, { relaxOverlap });
        expect(relevant.score, query).toBeGreaterThan(incidental.score);
        expect(incidental.diagnostic.matches.flatMap(match => match.matched_tokens ?? []))
          .not.toContain(noun);
      }
    }
  });

  it('credits the strongest trigger evidence once regardless of declaration order or repetition', () => {
    const query = 'prepare a design handoff for the booking flow';
    const trigger = 'prepare a handoff for a new session';
    const base = entry({ ...fixture.competitor, name: 'bookkeeping', triggers: [trigger] });
    const expected = scoreEntryDetailed(base, query).score;
    for (const triggers of [['handoff', trigger], [trigger, 'handoff'], ['handoff', trigger, 'handoff', trigger]]) {
      const result = scoreEntryDetailed({ ...base, triggers }, query);
      expect(result.score).toBeCloseTo(expected);
      expect(result.diagnostic.raw_score).toBeCloseTo(result.diagnostic.matches.reduce((sum, match) => sum + match.contribution, 0));
    }
  });

  it('retains plural normalization without merging unrelated nouns', () => {
    expect(tokenize('checkpoints bookings transcripts')).toEqual(['checkpoint', 'booking', 'transcript']);
  });

  it.each([
    'prepare a design handoff for the booking flow',
    'compare orbital spectra: prepare a design handoff for the booking flow and discuss further possibilities',
  ])('reuses contained-phrase evidence with the existing query weights: %s', query => {
    const base = entry({ name: 'design-studio', triggers: ['prepare a design handoff'] });
    const expected = scoreEntryDetailed(base, query).diagnostic.raw_score;
    for (const triggers of [
      ['design handoff', 'prepare a design handoff'],
      ['prepare a design handoff', 'design handoff', 'prepare a design handoff'],
    ]) {
      const result = scoreEntryDetailed({ ...base, triggers }, query);
      expect(result.diagnostic.raw_score).toBeCloseTo(expected);
    }
  });
});
