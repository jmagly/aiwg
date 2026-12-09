import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { checkChannelConstraints, parseChannelConstraints } from '../../../src/writing/channel-contract.js';
import fixtures from '../../fixtures/writing/channel-constraints.v1.json';

const schema = JSON.parse(readFileSync('schemas/artifacts/writing/channel-constraints.v1.schema.json', 'utf8'));
const validate = new Ajv2020({ strict: true }).compile(schema);
describe('channel constraint exchange contract', () => {
  it('accepts positive fixtures in JSON Schema and runtime', () => {
    for (const value of fixtures.positive) {
      expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
      expect(parseChannelConstraints(value)).toEqual(value);
    }
  });
  it('rejects negative fixtures in JSON Schema and runtime', () => {
    for (const value of fixtures.negative) {
      expect(validate(value), JSON.stringify(value)).toBe(false);
      expect(() => parseChannelConstraints(value)).toThrow();
    }
  });
  it('requires each support caveat and action exactly once in the same paragraph', () => {
    const c = parseChannelConstraints({ limitationPlacements: [{ action: 'Try `preview`.', limitation: 'Experimental support.' }] });
    expect(checkChannelConstraints('Try `preview`.\nExperimental support.', c).valid).toBe(true);
    for (const text of [
      'Try `preview`.',
      'Experimental support.',
      'Try `preview`.\n\nExperimental support.',
      'Try `preview`. Experimental support. Experimental support.',
      'Try `preview`. Experimental support.\n\nTry `preview`.',
      'Try `preview`.\r\n \t\r\nExperimental support.',
    ]) expect(checkChannelConstraints(text, c).issues).toContain('limitation-placement');
  });
  it('counts overlapping matches and never echoes literal content into diagnostics', () => {
    const c = parseChannelConstraints({ limitationPlacements: [{ action: 'aaa', limitation: 'secret caveat' }] });
    const result = checkChannelConstraints('aaaa secret caveat', c);
    expect(result.valid).toBe(false);
    expect(JSON.stringify(result.issues)).not.toContain('secret');
  });
  it('keeps limits and literal constraints explicit, including code points and Markdown syntax', () => {
    const text = '🙂 [Preview](https://example.test/a_(b)) Experimental support.';
    const c = parseChannelConstraints({ maxCharacters: [...text].length, requiredLiterals: ['[Preview](https://example.test/a_(b))'], forbiddenLiterals: ['The campaign should'] });
    expect(checkChannelConstraints(text, c).valid).toBe(true);
    expect(checkChannelConstraints(text, { ...c, maxCharacters: [...text].length - 1 }).issues).toContain('character-limit');
    expect(checkChannelConstraints(text.replace('a_(b)', 'a_b'), c).issues).toContain('required-literal');
    expect(checkChannelConstraints(text + ' The campaign should', c).issues).toContain('forbidden-literal');
  });
});
