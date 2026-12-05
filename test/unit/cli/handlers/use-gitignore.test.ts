/**
 * Regression test for #3635 finding 3: the first non-dry-run `aiwg use`
 * appends the AIWG runtime patterns to .gitignore (append-only, preserving
 * existing operator lines) instead of leaving doctor's gitignore warning.
 */

import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AIWG_RUNTIME_PATTERNS } from '../../../../src/config/gitignore.js';
import {
  ensureProviderGeneratedDirsIgnored,
  gitignorePatternsForDeploy,
} from '../../../../src/cli/handlers/use.js';

// Keep the required policy independent of the list supplied by the implementation.
const REQUIRED_RUNTIME_PATTERNS = [
  '.aiwg/working/',
  '.aiwg/backups/',
  '.aiwg/.index/',
  '.aiwg/ralph/',
  '.aiwg/ralph-external/',
  '.aiwg/security-engineering/reviews/disclosures/',
];

describe('first non-dry-run deploy ignores AIWG runtime dirs (#3635)', () => {
  it('appends runtime patterns and preserves existing .gitignore lines', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'aiwg-use-gitignore-'));
    try {
      const original = '# Operator patterns\nnode_modules/\n\n!important.txt\n';
      await writeFile(join(projectRoot, '.gitignore'), original);
      expect(gitignorePatternsForDeploy('codex')).toEqual(
        expect.arrayContaining(AIWG_RUNTIME_PATTERNS),
      );

      await ensureProviderGeneratedDirsIgnored(projectRoot, 'codex', {
        dryRun: false,
        verbose: false,
      });

      const content = await readFile(join(projectRoot, '.gitignore'), 'utf8');
      expect(content).toContain('node_modules/\n');
      expect(content.slice(0, original.length)).toBe(original);
      for (const pattern of new Set([...REQUIRED_RUNTIME_PATTERNS, ...AIWG_RUNTIME_PATTERNS])) {
        expect(content.split('\n')).toContain(pattern);
      }

      // Append-only: a second deploy adds nothing further.
      await ensureProviderGeneratedDirsIgnored(projectRoot, 'codex', {
        dryRun: false,
        verbose: false,
      });
      const rerun = await readFile(join(projectRoot, '.gitignore'), 'utf8');
      expect(rerun).toBe(content);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('creates .gitignore when missing and leaves it alone on dry runs', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'aiwg-use-gitignore-dry-'));
    try {
      await ensureProviderGeneratedDirsIgnored(projectRoot, 'codex', {
        dryRun: true,
        verbose: false,
      });
      await expect(readFile(join(projectRoot, '.gitignore'), 'utf8')).rejects.toThrow();

      await ensureProviderGeneratedDirsIgnored(projectRoot, 'codex', {
        dryRun: false,
        verbose: false,
      });
      const content = await readFile(join(projectRoot, '.gitignore'), 'utf8');
      for (const pattern of new Set([...REQUIRED_RUNTIME_PATTERNS, ...AIWG_RUNTIME_PATTERNS])) {
        expect(content.split('\n')).toContain(pattern);
      }
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });
});
