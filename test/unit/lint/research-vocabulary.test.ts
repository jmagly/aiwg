/** Canonical REF vocabulary and issue #4773 CLI regressions. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { main } from '../../../src/lint/cli.js';
import { loadRuleset } from '../../../src/lint/loader.js';
import { runLint } from '../../../src/lint/runner.js';
import type { LintResult, LintRuleset } from '../../../src/lint/types.js';

const framework = resolve('agentic/code/frameworks/research-complete');
const fields = ['status', 'publication_type'] as const;
const originalExitCode = process.exitCode;
let root: string;
let research: LintRuleset;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'aiwg-ref-vocabulary-'));
  research = (await loadRuleset(join(framework, 'lint'), 'research-complete'))!;
  process.exitCode = undefined;
});

afterEach(() => {
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function ref(name: string, status: string, publicationType: string): string {
  const dir = join(root, 'documentation/references');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, `---
title: Example source
authors: [Example Author]
year: 2026
publication_type: ${publicationType}
tags: [example]
status: ${status}
grade_rating: Low
documented_date: 2026-12-05
acquisition_method: manual
acquisition-obstacle:
  state: structurally-unobtainable
  detail: Publisher requires a subscription
  paths-tried: [Publisher returned HTTP 403]
---
# Example source
`);
  return file;
}

describe('documented REF vocabularies', () => {
  it('keeps every guide enum identical to the canonical lint enum and derived pattern', () => {
    const guide = readFileSync(join(framework, 'templates/reference-templates-guide.md'), 'utf8');
    const rule = research.rules.find(rule => rule.id === 'research/ref-frontmatter')!;
    for (const field of fields) {
      const row = guide.split('\n').find(line => line.startsWith(`| \`${field}\` |`))!;
      const documented = [...row.split('|')[4].matchAll(/`([^`]+)`/g)].map(match => match[1]);
      const check = rule.checks.find(check => check.field === field)!;
      expect(documented.length).toBeGreaterThan(0);
      expect(check.enum).toEqual(documented);
      // Equality catches extra accepted values as well as missing documented ones.
      expect(check.pattern).toBe(`^(${documented.join('|')})$`);
      for (const value of documented) expect(new RegExp(check.pattern!).test(value)).toBe(true);
    }
    expect(guide).toContain('../lint/ref-frontmatter.yaml');
  });

  it('points inducers and the REF template to the canonical vocabulary', () => {
    const skill = readFileSync(join(framework, 'skills/induct-research/SKILL.md'), 'utf8');
    const template = readFileSync(join(framework, 'elaboration/templates/REF-XXX-template.md'), 'utf8');
    expect(skill).toContain('templates/reference-templates-guide.md');
    expect(skill).toContain('lint/ref-frontmatter.yaml');
    expect(template).toContain('../../templates/reference-templates-guide.md#frontmatter-field-reference');
    // Cover literal instructions/examples wherever REF metadata is defined.
    const sidecar = readFileSync(join(framework, 'templates/citation-sidecar.md'), 'utf8');
    for (const text of [template, sidecar]) {
      for (const match of text.matchAll(/^(status|publication_type): ([\w-]+)/gm)) {
        const check = research.rules.find(rule => rule.id === 'research/ref-frontmatter')!
          .checks.find(check => check.field === match[1])!;
        expect(check.enum).toContain(match[2]);
      }
    }
    for (const value of ['placeholder', 'pending-acquisition', 'acquisition-deficit']) {
      const check = research.rules.find(rule => rule.id === 'research/ref-frontmatter')!
        .checks.find(check => check.field === 'status')!;
      expect(check.enum).toContain(value);
    }
  });

  it('accepts every canonical value through the loaded research ruleset', async () => {
    const rule = research.rules.find(rule => rule.id === 'research/ref-frontmatter')!;
    let id = 100;
    for (const field of fields) {
      for (const value of rule.checks.find(check => check.field === field)!.enum!) {
        ref(`REF-${id++}.md`, field === 'status' ? value : 'documented',
          field === 'publication_type' ? value : 'academic-paper');
      }
    }
    const result = await runLint(root, [research], { failOn: 'warn' });
    expect(result.summary).toMatchObject({ filesChecked: id - 100, errors: 0, warnings: 0, passed: true });
  });
});

describe('issue #4773', () => {
  it('reproduces both old warnings and clears both original CLI commands with temporary REFs', async () => {
    const files = [
      ref('REF-5532-beyond-radial-limits.md', 'acquisition-deficit', 'academic-paper'),
      ref('REF-5544-domestic-radar-gait-dataset.md', 'documented', 'dataset'),
    ];
    const previousPatterns: Record<string, string> = {
      status: '^(pending|acquired|documented|quality-assessed|integrated)$',
      publication_type: '^(academic-paper|blog-post|documentation|book-chapter|preprint|technical-report)$',
    };
    const oldRuleset = {
      ...research,
      rules: research.rules.map(rule => rule.id !== 'research/ref-frontmatter' ? rule : {
        ...rule,
        checks: rule.checks.map(check => check.field && previousPatterns[check.field]
          ? { ...check, enum: undefined, pattern: previousPatterns[check.field] } : check),
      }),
    };
    const before = await runLint(root, [oldRuleset]);
    expect(before.summary.warnings).toBe(2);
    expect(before.diagnostics.filter(d => d.severity === 'warn').map(d => d.message)).toEqual(expect.arrayContaining([
      expect.stringContaining("field 'status' value 'acquisition-deficit' does not match pattern"),
      expect.stringContaining("field 'publication_type' value 'dataset' does not match pattern"),
    ]));

    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    for (const file of files) {
      await main([file, '--ruleset', 'research', '--format', 'json', '--ci']);
      const result: LintResult = JSON.parse(output.mock.calls.at(-1)![0]);
      expect(result.summary).toMatchObject({ filesChecked: 1, errors: 0, warnings: 0, passed: true });
      expect(result.diagnostics.filter(d => d.ruleId === 'research/ref-frontmatter')).toEqual([]);
      expect(process.exitCode).toBeUndefined();
    }
  });

  it.each([
    ['archived', 'technical_report'],
    ['web-archived', 'software'],
    ['archived', 'conference-paper'],
    ['web-archived', 'web-article'],
    ['invented-status', 'invented-publication'],
    ['documented-extra', 'dataset-extra'],
    ['DOCUMENTED', 'DATASET'],
  ])('still warns for noncanonical values %s / %s', async (status, publicationType) => {
    ref('REF-999.md', status, publicationType);
    const result = await runLint(root, [research], { failOn: 'warn' });
    const warnings = result.diagnostics.filter(d => d.ruleId === 'research/ref-frontmatter');
    expect(warnings).toHaveLength(2);
    expect(warnings.every(d => d.severity === 'warn')).toBe(true);
    expect(result.summary.passed).toBe(false);
  });
});
