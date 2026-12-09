/**
 * Receipt-verified removal of Grok Build native rules and the generated
 * bound-rules index, plus the inspect expectations derived from receipts.
 *
 * @issue #2577
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { uninstall } from '../../../tools/agents/providers/grok-build.mjs';
import { grokManagedInspectExpectations } from '../../../src/cli/services/deployment-verification.js';

const REPO_ROOT = resolve(__dirname, '../../..');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const digest = (content: string) => `sha256:${createHash('sha256').update(content).digest('hex')}`;
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'aiwg-grok-rule-removal-'));
  roots.push(root);
  const rules = join(root, '.grok', 'rules');
  const bound = join(root, '.grok-build');
  const agents = join(root, '.grok', 'agents');
  for (const dir of [rules, bound, agents]) mkdirSync(dir, { recursive: true });
  const files: Record<string, string> = {
    [join(rules, 'kept-rule.md')]: '# AIWG rule\n',
    [join(rules, 'edited-rule.md')]: '# AIWG rule two\n',
    [join(rules, 'RULES-INDEX.md')]: '# Index\n',
    [join(rules, 'operator.md')]: '# Operator rule\n',
    [join(bound, 'RULES-BOUND.md')]: '# Bound rules\n',
    [join(agents, 'aiwg-agent.md')]: '---\nname: "Display Name"\ndescription: d\n---\nname: not-this\n',
  };
  for (const [file, content] of Object.entries(files)) writeFileSync(file, content);
  writeFileSync(join(rules, '.aiwg-manifest.json'), JSON.stringify({ managed: {
    'kept-rule.md': { hash: digest('# AIWG rule\n'), owners: ['x'], kind: 'rule' },
    'edited-rule.md': { hash: digest('# AIWG rule two\n'), owners: ['x'], kind: 'rule' },
    'RULES-INDEX.md': { hash: digest('# Index\n'), owners: ['x'], kind: 'rule-index' },
  } }));
  writeFileSync(join(bound, '.aiwg-manifest.json'), JSON.stringify({ managed: {
    'RULES-BOUND.md': { hash: digest('# Bound rules\n'), owners: ['x'], kind: 'generated' },
  } }));
  writeFileSync(join(agents, '.aiwg-manifest.json'), JSON.stringify({ managed: {
    'aiwg-agent.md': { hash: digest(files[join(agents, 'aiwg-agent.md')]), source: 'bundled' },
  } }));
  return { root, rules, bound, agents };
}

describe('grok-build uninstall: native rules and bound-rules index', () => {
  it('removes unchanged receipt-tracked rules and preserves edited and operator rules', () => {
    const { root, rules, bound } = fixture();
    writeFileSync(join(rules, 'edited-rule.md'), '# AIWG rule two\nOperator edit.\n');
    const preview = uninstall(root, { dryRun: true, srcRoot: REPO_ROOT });
    expect(preview.planned).toEqual(expect.arrayContaining([
      join('.grok', 'rules', 'kept-rule.md'), join('.grok', 'rules', 'RULES-INDEX.md'), join('.grok-build', 'RULES-BOUND.md'),
    ]));
    expect(preview.skipped).toContain(join('.grok', 'rules', 'edited-rule.md'));
    expect(existsSync(join(rules, 'kept-rule.md'))).toBe(true);

    const report = uninstall(root, { srcRoot: REPO_ROOT });
    expect(report.skipped).toEqual([join('.grok', 'rules', 'edited-rule.md')]);
    expect(existsSync(join(rules, 'kept-rule.md'))).toBe(false);
    expect(existsSync(join(rules, 'RULES-INDEX.md'))).toBe(false);
    expect(readFileSync(join(rules, 'edited-rule.md'), 'utf8')).toContain('Operator edit.');
    expect(readFileSync(join(rules, 'operator.md'), 'utf8')).toBe('# Operator rule\n');
    // The receipt keeps only the preserved entry; the emptied bound dir goes away.
    expect(Object.keys(JSON.parse(readFileSync(join(rules, '.aiwg-manifest.json'), 'utf8')).managed)).toEqual(['edited-rule.md']);
    expect(existsSync(bound)).toBe(false);
  });

  it('drops the emptied rules directory and receipt when every rule was AIWG-owned', () => {
    const { root, rules } = fixture();
    rmSync(join(rules, 'operator.md'));
    const report = uninstall(root, { srcRoot: REPO_ROOT });
    expect(report.skipped).toEqual([]);
    expect(existsSync(rules)).toBe(false);
  });

  it('does not remove a receipt entry whose kind is not an AIWG rule', () => {
    const { root, rules } = fixture();
    const manifest = JSON.parse(readFileSync(join(rules, '.aiwg-manifest.json'), 'utf8'));
    manifest.managed['kept-rule.md'].kind = 'foreign';
    writeFileSync(join(rules, '.aiwg-manifest.json'), JSON.stringify(manifest));
    const report = uninstall(root, { srcRoot: REPO_ROOT });
    expect(report.skipped).toContain(join('.grok', 'rules', 'kept-rule.md'));
    expect(existsSync(join(rules, 'kept-rule.md'))).toBe(true);
  });

  it('only removes RULES-BOUND.md from .grok-build, even for other generated receipts', () => {
    const { root, bound } = fixture();
    writeFileSync(join(bound, 'OTHER.md'), '# Other\n');
    const manifest = JSON.parse(readFileSync(join(bound, '.aiwg-manifest.json'), 'utf8'));
    manifest.managed['OTHER.md'] = { hash: digest('# Other\n'), kind: 'generated' };
    writeFileSync(join(bound, '.aiwg-manifest.json'), JSON.stringify(manifest));
    const report = uninstall(root, { srcRoot: REPO_ROOT });
    expect(report.skipped).toContain(join('.grok-build', 'OTHER.md'));
    expect(existsSync(join(bound, 'OTHER.md'))).toBe(true);
    expect(existsSync(join(bound, 'RULES-BOUND.md'))).toBe(false);
  });

  it('treats a corrupt rules receipt as unverifiable without blocking agent removal', () => {
    const { root, rules, agents } = fixture();
    writeFileSync(join(rules, '.aiwg-manifest.json'), '{not json');
    const report = uninstall(root, { srcRoot: REPO_ROOT });
    expect(report.skipped).toContain(join('.grok', 'rules', '.aiwg-manifest.json'));
    expect(existsSync(join(rules, 'kept-rule.md'))).toBe(true);
    expect(existsSync(join(agents, 'aiwg-agent.md'))).toBe(false);
  });
});

describe('grokManagedInspectExpectations', () => {
  it('does not require edited rules or anything under a symlinked .grok', async () => {
    const { root, rules } = fixture();
    writeFileSync(join(rules, 'edited-rule.md'), '# AIWG rule two\nOperator edit.\n');
    expect((await grokManagedInspectExpectations(root)).rulePaths).not.toContain(join('.grok', 'rules', 'edited-rule.md'));
    const linked = mkdtempSync(join(tmpdir(), 'aiwg-grok-linked-'));
    roots.push(linked);
    symlinkSync(join(root, '.grok'), join(linked, '.grok'), 'dir');
    expect(await grokManagedInspectExpectations(linked)).toEqual({ rulePaths: [], agentNames: [] });
  });

  it('derives rule paths and frontmatter agent names from receipts only', async () => {
    const { root } = fixture();
    const expected = await grokManagedInspectExpectations(root);
    expect(expected.rulePaths).toEqual([
      join('.grok', 'rules', 'RULES-INDEX.md'), join('.grok', 'rules', 'edited-rule.md'), join('.grok', 'rules', 'kept-rule.md'),
    ]);
    expect(expected.rulePaths).not.toContain(join('.grok', 'rules', 'operator.md'));
    expect(expected.agentNames).toEqual(['Display Name']);
  });

  it('yields no expectations for missing or malformed receipts', async () => {
    const { root, rules } = fixture();
    writeFileSync(join(rules, '.aiwg-manifest.json'), '{not json');
    rmSync(join(root, '.grok', 'agents'), { recursive: true });
    expect(await grokManagedInspectExpectations(root)).toEqual({ rulePaths: [], agentNames: [] });
  });
});
