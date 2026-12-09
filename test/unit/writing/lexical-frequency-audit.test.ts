// Frequency markers remain dated, advisory editing prompts on the shipped surfaces.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { parseLexicalAudit } from '../../../src/writing/lexical-frequency-audit.js';
import { scanCurrentPatterns } from '../../../src/writing/current-patterns.js';
import { diagnoseWritingBatch } from '../../../src/writing/contextual-diagnostics.js';
import { writingHandler } from '../../../src/cli/handlers/writing.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const fixtures = 'test/fixtures/writing/lexical-frequency-audit';
const addon = 'agentic/code/addons/writing-quality';
const catalogue = read(`${addon}/skills/ai-pattern-detection/references/current-patterns.json`);
const require = createRequire(import.meta.url);
const Ajv = require('ajv/dist/2020.js').default;
const ajv = new Ajv({ strict: true });
require('ajv-formats')(ajv);
const validate = ajv.compile(read('schemas/artifacts/writing/lexical-frequency-audit.v1.schema.json'));
const validateCatalogue = ajv.compile(read('schemas/artifacts/writing/current-patterns-catalogue.v1.schema.json'));
const cases = read(`${fixtures}/cases.json`);
const scanner = path.resolve(`${addon}/skills/ai-pattern-detection/scripts/pattern_scanner.py`);

function inTemp<T>(run: (root: string) => T): T {
  const root = mkdtempSync(path.join(tmpdir(), 'lexical-audit-'));
  try { return run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
function python(text: string) {
  return inTemp(root => {
    const file = path.join(root, 'draft.md'); writeFileSync(file, text);
    return JSON.parse(execFileSync('python3', ['-I', scanner, '--cross', file], {
      encoding: 'utf8', timeout: 30_000, env: { ...process.env, HOME: root, XDG_CONFIG_HOME: root, AIWG_DECISION_ENABLED: '0' },
    }))[file];
  });
}

describe('dated lexical frequency audit (#4874)', () => {
  it('validates the shipped audit and positive fixture with the schema and runtime loader', () => {
    for (const data of [catalogue.lexicon, read(`${fixtures}/valid.json`)]) {
      expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
      expect(parseLexicalAudit(data)).toEqual(data);
    }
    expect(validateCatalogue(catalogue), JSON.stringify(validateCatalogue.errors)).toBe(true);
    expect(validateCatalogue(read(`${fixtures}/invalid-evidence.json`))).toBe(false);
  });

  it('rejects cut-tier lexicons instead of allowing future catalogue escalation', () => {
    const invalid = read(`${fixtures}/invalid-cut.json`);
    expect(validate(invalid)).toBe(false);
    expect(() => parseLexicalAudit(invalid)).toThrow();
    const source = `import json, runpy, sys\nm = runpy.run_path(sys.argv[1])\nm['current_matches'].__globals__['CATALOGUE']['lexicon'] = json.loads(sys.stdin.read())\nlist(m['current_matches']('leverage multifaceted'))`;
    expect(() => inTemp(root => execFileSync('python3', ['-I', '-c', source, scanner], {
      input: JSON.stringify(invalid), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 30_000,
      env: { ...process.env, HOME: root, XDG_CONFIG_HOME: root },
    }))).toThrow();
  });

  it.each(cases.positive)('keeps $text advisory and capped at $tier', ({ text, tier, count }) => {
    expect(scanCurrentPatterns(text).filter(f => f.ruleId === 'lexical-cluster')).toHaveLength(count);
    for (const finding of scanCurrentPatterns(text)) expect(finding.tier).toBe(tier);
    for (const finding of python(text).matches) expect(finding).toMatchObject({ pattern: 'lexical-cluster', tier });
    const result = diagnoseWritingBatch([{ id: 'draft', content: text }], { cross: true }).get('draft')!;
    expect(result.publicationGate).toBe(false);
    expect(result.diagnostics.filter(f => f.ruleId === 'lexical-cluster')).toHaveLength(count);
    for (const finding of result.diagnostics) expect(finding).toMatchObject({ authority: 'advisory', tier });
  });

  it.each(cases.negative)('preserves a lone marker, former tell or punctuation: %s', text => {
    expect(scanCurrentPatterns(text)).toEqual([]);
    expect(python(text).matches).toEqual([]);
  });

  it('keeps the headless campaign command successful with lexical findings in text and JSON', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'lexical-cli-'));
    try {
      vi.stubEnv('HOME', root);
      vi.stubEnv('XDG_CONFIG_HOME', root);
      vi.stubEnv('AIWG_DECISION_ENABLED', '0');
      writeFileSync(path.join(root, 'draft.md'), cases.positive[0].text);
      for (const flags of [[], ['--json']]) {
        const result = await writingHandler.execute({ cwd: root, args: ['--cross', ...flags, 'draft.md'], frameworkRoot: process.cwd(), dryRun: false } as Parameters<typeof writingHandler.execute>[0]);
        expect(result.exitCode).toBe(0);
        expect(result.message).toContain('lexical-cluster');
        if (flags.length) {
          const report = JSON.parse(result.message!)[path.join(root, 'draft.md')];
          expect(report.publicationGate).toBe(false);
          expect(report.diagnostics[0]).toMatchObject({ tier: 'check', authority: 'advisory' });
        } else expect(result.message).toContain('[check]');
      }
    } finally { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); }
  });
});
