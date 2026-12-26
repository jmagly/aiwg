/**
 * `aiwg effect` documentation stays in step with the CLI (#2720): the help
 * text, docs/cli/reference.md and man/aiwg.1 list every subcommand and every
 * exit code, and the contract's exit-code table matches EFFECT_EXIT_CODES.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EFFECT_SUBCOMMANDS, effectUsage } from '../../../src/cli/handlers/effect.js';
import { EFFECT_EXIT_CODES } from '../../../src/effects/index.js';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const codes = [...new Set(Object.values(EFFECT_EXIT_CODES))].sort((a, b) => a - b);
const outcomes = [
  [EFFECT_EXIT_CODES.ok, 'present or recorded'],
  [EFFECT_EXIT_CODES.internal, 'internal error'],
  [EFFECT_EXIT_CODES.usage, 'usage error'],
  [EFFECT_EXIT_CODES.absent, 'absent'],
  [EFFECT_EXIT_CODES.unknown, 'unknown'],
  [EFFECT_EXIT_CODES.conflict, 'conflict'],
  [EFFECT_EXIT_CODES.integrity, 'integrity failure'],
  [EFFECT_EXIT_CODES.artifactRootUnavailable, 'artifact root unavailable'],
] as const;

describe('aiwg effect documentation', () => {
  const reference = read('docs/cli/reference.md');
  const section = reference.split('## Effect Ledger Commands')[1]?.split('\n## ')[0] ?? '';
  const man = read('man/aiwg.1');
  const help = effectUsage();

  it('documents the transit build prerequisite, third consent and grant staging', () => {
    const transit = read('docs/cli/trust-reference.md').split('## OpenBao transit signing')[1].split('## Prepare a first root')[0];
    expect(transit).toContain('npm run build:cli'); expect(transit).toContain('`dist/`');
    expect(transit).toContain('third confirmation'); expect(transit).toContain('full plan digest');
    expect(transit).toContain('not-yet-registered'); expect(transit).toContain('--grant "$GRANT"');
    expect(transit).toContain('requalification'); expect(transit).toContain('Resolved symlink');
  });

  it('states the operator attestation boundary for qualification imports in both operator references', () => {
    for (const path of ['docs/cli/trust-reference.md', 'docs/security/key-storage-options.md']) {
      const doc = read(path);
      expect(doc).toContain('`register --record-kind qualification` imports an **operator-attested record**');
      expect(doc).toContain('AIWG verifies its shape and bindings, but does not verify that the measurements\nhappened.');
      expect(doc).toContain('TRANSIT_PROSPECTIVE_BINDING_REQUIRED');
    }
    const reference = read('docs/cli/trust-reference.md');
    expect(reference).toContain('one native\n`aiwg_authorization_grant_request` command per consumer');
    expect(reference).toContain('--authorize "$PLAN"');
  });

  it('lists every subcommand in the help text, the reference and the man page', () => {
    expect(section).not.toBe('');
    for (const sub of EFFECT_SUBCOMMANDS) {
      expect(help, `help: ${sub}`).toContain(`aiwg effect ${sub}`);
      expect(section, `reference: ${sub}`).toContain(`aiwg effect ${sub}`);
      expect(section, `reference table: ${sub}`).toContain(`| \`${sub}\` |`);
      expect(man, `man: ${sub}`).toMatch(new RegExp(`^\\.B effect ${sub.replace('-', '\\\\?-')}\\b`, 'm'));
    }
  });

  it('documents every exit code in the help text, the reference and the man page', () => {
    const manExit = man.split('.B aiwg effect')[1] ?? '';
    for (const [code, outcome] of outcomes) {
      expect(help, `help: ${code}`).toMatch(new RegExp(`\\b${code} ${outcome}\\b`));
      expect(section, `reference: ${code}`).toContain(`| \`${code}\` |`);
      expect(manExit, `man: ${code}`).toMatch(new RegExp(`^\\.B ${code}$`, 'm'));
      expect(section, `reference outcome: ${code}`).toMatch(new RegExp(`\\| \`${code}\` \\| ${outcome}\\b`, 'i'));
      expect(manExit, `man outcome: ${code}`).toMatch(new RegExp(`^\\.B ${code}\\n${outcome}\\b`, 'im'));
    }
  });

  it('matches the contract exit-code table', () => {
    const contract = read('docs/contracts/effect-ledger.v1.md');
    const table = contract.split('<!-- effect-exit-codes:begin -->')[1]?.split('<!-- effect-exit-codes:end -->')[0] ?? '';
    const documented = [...table.matchAll(/^\| `(\d+)` \|/gm)].map(match => Number(match[1]));
    expect(documented).toEqual(codes);
    const documentedOutcomes = [...table.matchAll(/^\| `(\d+)` \| ([^|]+) \|/gm)]
      .map(match => [Number(match[1]), match[2].trim()]);
    expect(documentedOutcomes).toEqual(outcomes);
  });
});
