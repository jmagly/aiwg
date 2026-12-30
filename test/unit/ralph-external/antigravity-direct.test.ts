// Regressions for the agy 1.5.10 (#4348) and 1.6.5 direct-worker contracts.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AntigravityAdapter, buildAntigravityStdinFrame, ANTIGRAVITY_SUPPORTED_VERSIONS }
  from '../../../tools/ralph-external/lib/antigravity-adapter.mjs';
import { workerVersionRangeMismatch } from '../../../src/models/worker-installation.mjs';
import { loadProviderModelCapabilities } from '../../../src/models/provider-policy.js';

const adapter = new AntigravityAdapter();
const args = (model: string, effort: string, cliVersion = '1.6.5') => adapter.buildWorkerArgs({ cliVersion, brief: 'brief', cwd: '/work',
  selected: { model, effort: { value: effort } } }, null, { sandbox: 'read-only' });

describe('agy 1.5.10 direct-worker regression', () => {
  it('frames a candidate structured user message as one escaped NDJSON line and EOF', () => {
    const brief = 'first\n{"event":"user"}\r\n"quoted" café';
    const bytes = buildAntigravityStdinFrame(Buffer.from(brief));
    expect(bytes.toString()).toBe(JSON.stringify({ event: 'user', message: { content: brief } }) + '\n');
    expect(bytes.toString().split('\n')).toHaveLength(2);
    expect(buildAntigravityStdinFrame(new Uint8Array(Buffer.from('brief'))))
      .toEqual(buildAntigravityStdinFrame('brief'));
  });
  it.each(['', '\0', 42, new Uint8Array([0xff])])('refuses malformed brief %j', brief => {
    expect(() => buildAntigravityStdinFrame(brief as any)).toThrow();
  });
  for (const family of ['neon', 'argon', 'hydrogen']) {
    it.each(['low', 'medium', 'high', 'xhigh'])(`maps ${family} effort %s into the model id without --effort`, effort => {
      const expected = ['--input-format', 'stream-json', '--output-format', 'stream-json',
        '--model', `gemini-4-${family}-${effort}`, '--sandbox', '--disable-slash-commands'];
      expect(args(`gemini-4-${family}`, effort, '1.5.10')).toEqual(expected);
      expect(args(`gemini-4-${family}-low`, effort, '1.5.10')).toEqual(expected);
    });
  }
  it.each(['gemini-3-pro', 'gemini-pro-orchestrator-neon', 'unknown-model', 'gemini-4-neon-max'])
    ('refuses unevidenced effort support for %s', model => {
      expect(() => args(model, 'low', '1.5.10')).toThrow(/model.*effort|effort.*model/i);
    });
  it('refuses max rather than silently downgrading the selected effort', () => {
    expect(() => args('gemini-4-neon-low', 'max', '1.5.10')).toThrow(/effort/i);
  });
});

describe('agy 1.6.5 direct-worker contract', () => {
  for (const family of ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen']) {
    const levels = ['low', 'medium', 'high'];
    if (family !== 'gemini-4-carbon') levels.push('xhigh');
    it.each(levels)(`encodes ${family} effort %s without a separate flag`, effort => {
      const expected = ['--input-format', 'stream-json', '--output-format', 'stream-json',
        '--model', `${family}-${effort}`, '--sandbox', '--disable-slash-commands'];
      expect(args(family, effort)).toEqual(expected);
      expect(args(`${family}-medium`, effort)).toEqual(expected);
    });
  }
  it.each([
    ['gemini-4-carbon', 'xhigh'], ['gemini-4-carbon-xhigh', 'low'], ['gemini-4-helium', 'high'],
    ['gemini-4-argon-medium', 'medium'], ['gemini-pro-orchestrator', 'low'],
    ['gemini-pro-orchestrator-neon', 'high'], ['gemini-helium', 'none'], ['gemini-helium', 'max'],
    ['claude-opus-5-5-high', 'high'], ['claude-sonnet-5-5-low', 'low'], ['anthropic/claude-future', 'high'],
  ])('refuses %s with %s', (model, effort) => {
    expect(() => args(model, effort)).toThrow(/Gemini|effort/);
  });
  it.each(['gemini-4-carbon', 'gemini-helium'])('does not backport %s to 1.5.x', model => {
    expect(() => args(model, 'low', '1.5.10')).toThrow(/Gemini/);
  });
  it('accepts both release lines without claiming dispatch qualification', () => {
    const registry = loadProviderModelCapabilities().providers.antigravity.workerHealthAdapter!;
    expect(ANTIGRAVITY_SUPPORTED_VERSIONS).toEqual(['>=1.5.10 <1.7.0']);
    expect(registry.supportedVersions).toBe('>=1.5.10 <1.7.0');
    expect(registry.invocationProfiles!['direct-shell'].supportedVersions).toBe('>=1.5.10 <1.7.0');
    const ranges = [registry.supportedVersions, registry.invocationProfiles!['direct-shell'].supportedVersions];
    for (const version of ['1.5.10', '1.5.17', '1.6.5']) {
      expect(workerVersionRangeMismatch(version, ranges, 'antigravity')).toBeNull();
    }
    for (const version of ['1.5.9', '1.7.0', '2.0.0']) {
      expect(workerVersionRangeMismatch(version, ranges, 'antigravity')).toBe(ranges[0]);
    }
    expect(loadProviderModelCapabilities().providers.antigravity.effortValues)
      .toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(registry.invocation.argv).not.toContain('--effort');
    expect(registry.qualification.status).toBe('unqualified');
    expect(registry.invocationProfiles!['direct-shell'].health.qualification.status).toBe('unqualified');
    const catalog = JSON.parse(readFileSync('agentic/code/providers/model-catalog.v1.json', 'utf8'));
    for (const pin of Object.values(catalog.providers.antigravity.roles)) {
      expect(pin).toMatchObject({ status: 'unverified', observed: false });
    }
    expect(Object.values(catalog.providers.antigravity.roles).map((role: any) => role.id))
      .toEqual(['gemini-4-neon-high', 'gemini-4-neon-medium', 'gemini-4-hydrogen-low']);
  });
});
