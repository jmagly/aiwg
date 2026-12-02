/**
 * CLAUDE.md hook injector — ensures CLAUDE.md contains an AIWG-managed
 * marker block with canonical `@WORKSPACE.md` then `@AIWG.md` includes.
 *
 * For provider=claude, AIWG.md still gets generated at project root the
 * same way as for other providers. The difference: claude reads CLAUDE.md
 * natively (not AGENTS.md), so we need a different bridge — a managed
 * block inside CLAUDE.md that pulls AIWG.md in via `@-mention`.
 *
 * Design:
 * - Marker block delimits AIWG-managed content; operator content outside
 *   the block is never touched.
 * - If CLAUDE.md exists without the block, append the block to the end.
 * - If CLAUDE.md exists with the block, update the block in place.
 * - If CLAUDE.md does not exist, create a minimal CLAUDE.md with just
 *   the marker block (operator will add their own content later).
 * - `--force` allows replacing the marker block content even when the
 *   block has been operator-modified inside (with backup).
 *
 * @issue #1437
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import {
  buildProviderBootstrapBlock,
  PROVIDER_BOOTSTRAP_START,
  PROVIDER_BOOTSTRAP_END,
  dedupeProviderBootstrap,
} from './workspace-context.js';
import { dominantLineEnding, withLineEnding } from './line-endings.js';
import { assertSafeContextFile, writeContextFileSync } from './context-file-safety.js';
import { CLAUDE_ARTIFACT_DESTINATIONS, type ArtifactOutputsConfig } from '../../artifacts/output-policy.js';

export const CLAUDE_HOOK_START = '<!-- AIWG:claude-md-hook:start -->';
export const CLAUDE_HOOK_END = '<!-- AIWG:claude-md-hook:end -->';

/**
 * The managed block that gets inserted into CLAUDE.md. Tells Claude Code
 * to load AIWG.md as the project context entry point. Kept short — the
 * actual context lives in AIWG.md.
 */
export function buildClaudeHookBlock(_policy: ArtifactOutputsConfig = {}): string {
  return [
    CLAUDE_HOOK_START,
    '',
    buildProviderBootstrapBlock('claude'),
    // Plain-text pointer, deliberately not an `@` import: the raw JSON config
    // is several KB and would be pulled into every system prompt (#3451).
    'Project configuration: `.aiwg/aiwg.config` (not auto-loaded; run `aiwg config show --project` to view it).',
    '',
    'Artifact destination authority: `aiwg show rule artifact-output-policy` (kernel).',
    `Claude presentation destinations: ${CLAUDE_ARTIFACT_DESTINATIONS.map(id => '`' + id + '`').join(', ')} (subject to that policy and adapter availability).`,
    '',
    '<!--',
    '  This block is managed by `aiwg regenerate` and `aiwg use`.',
    '  Operator content above and below this block is preserved on regenerate.',
    '  Edit WORKSPACE.md Project Context or optional .aiwg/AIWG.md operator notes,',
    '  then run `aiwg regenerate`.',
    '-->',
    '',
    CLAUDE_HOOK_END,
  ].join('\n');
}

export interface ClaudeHookOptions {
  /** Whether to back up operator-modified content before replacing the block */
  force?: boolean;
  /** When true, refuse to update the block if it has drifted from canonical */
  detectExistingFiles?: boolean;
}

export interface ClaudeHookResult {
  /** Path of CLAUDE.md (always set if any action attempted) */
  claudeMdPath: string;
  /** What happened */
  action: 'created' | 'inserted' | 'updated' | 'unchanged' | 'skipped';
  /** Backup file path if --force replaced operator content */
  backupPath?: string;
  /** Non-fatal warnings */
  warnings: string[];
}

/** Keep the first managed hook block and drop any later complete copies. */
function collapseExtraHookBlocks(content: string): string {
  const first = content.indexOf(CLAUDE_HOOK_START);
  if (first === -1) return content;
  const firstEnd = content.indexOf(CLAUDE_HOOK_END, first);
  if (firstEnd === -1) return content;
  const blockEnd = firstEnd + CLAUDE_HOOK_END.length;
  let tail = content.slice(blockEnd);
  const before = tail;
  for (;;) {
    const s = tail.indexOf(CLAUDE_HOOK_START);
    if (s === -1) break;
    const e = tail.indexOf(CLAUDE_HOOK_END, s);
    if (e === -1) break;
    tail = tail.slice(0, s) + tail.slice(e + CLAUDE_HOOK_END.length);
  }
  if (tail === before) return content;
  return content.slice(0, blockEnd) + tail.replace(/(?:\r?\n){3,}/g, '\n\n');
}

/**
 * Ensure CLAUDE.md at projectPath contains the AIWG-managed marker block
 * pointing at AIWG.md. Returns a result describing what was done.
 */
export async function ensureClaudeMdHook(
  projectPath: string,
  opts: ClaudeHookOptions = {},
): Promise<ClaudeHookResult> {
  const claudeMdPath = path.join(projectPath, 'CLAUDE.md');
  await assertSafeContextFile(claudeMdPath);
  const result: ClaudeHookResult = {
    claudeMdPath,
    action: 'skipped',
    warnings: [],
  };

  let block = buildClaudeHookBlock();

  // Case 1: CLAUDE.md does not exist — create a minimal one with just the block.
  let existing: string;
  try {
    existing = await fs.readFile(claudeMdPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      const minimal = `${block}\n`;
      writeContextFileSync(claudeMdPath, minimal, 'utf8');
      result.action = 'created';
      return result;
    }
    throw err;
  }

  // Repair duplicates left by earlier generations before locating markers, so
  // regeneration converges on exactly one bootstrap (#3451).
  const original = existing;
  existing = collapseExtraHookBlocks(dedupeProviderBootstrap(existing));
  const repaired = existing !== original;

  const lineEnding = dominantLineEnding(existing);
  block = withLineEnding(block, lineEnding);

  const startIdx = existing.indexOf(CLAUDE_HOOK_START);
  const endIdx = existing.indexOf(CLAUDE_HOOK_END);

  // Case 2: marker block does not exist — append the block to end of file.
  if (startIdx === -1 && endIdx === -1) {
    const bootstrapStarts = existing.split(PROVIDER_BOOTSTRAP_START).length - 1;
    const bootstrapEnds = existing.split(PROVIDER_BOOTSTRAP_END).length - 1;

    // Current and legacy AIWG initialization may have emitted the provider
    // bootstrap directly. Migrate that exact managed block in place instead
    // of appending a hook containing a second copy (#1867).
    if (bootstrapStarts === 1 && bootstrapEnds === 1) {
      const bootstrapStartIdx = existing.indexOf(PROVIDER_BOOTSTRAP_START);
      const bootstrapEndIdx = existing.indexOf(PROVIDER_BOOTSTRAP_END, bootstrapStartIdx)
        + PROVIDER_BOOTSTRAP_END.length;
      const updated =
        existing.substring(0, bootstrapStartIdx)
        + block
        + existing.substring(bootstrapEndIdx);
      writeContextFileSync(claudeMdPath, dedupeProviderBootstrap(updated), 'utf8');
      result.action = 'updated';
      return result;
    }

    if (bootstrapStarts !== bootstrapEnds || bootstrapStarts > 1) {
      result.warnings.push(
        'CLAUDE.md has malformed or duplicate AIWG provider-bootstrap markers; refusing to append a second managed bootstrap.',
      );
      return result;
    }

    // Ensure the file ends with a single newline before appending.
    const trimmed = existing.replace(/(?:\r?\n)+$/, lineEnding);
    const updated = `${trimmed}${lineEnding}${block}${lineEnding}`;
    writeContextFileSync(claudeMdPath, dedupeProviderBootstrap(updated), 'utf8');
    result.action = 'inserted';
    return result;
  }

  // Marker block is present but malformed (one of the two markers missing).
  if (startIdx === -1 || endIdx === -1) {
    result.warnings.push(
      `CLAUDE.md has a malformed AIWG hook block (one marker missing). Re-run with --force to repair.`,
    );
    if (!opts.force) {
      return result;
    }
    // With --force, back up and append a fresh block.
    if (opts.detectExistingFiles !== false) {
      const backupPath = `${claudeMdPath}.bak.${new Date().toISOString().replace(/[:.]/g, '-')}`;
      writeContextFileSync(backupPath, existing, 'utf8');
      result.backupPath = backupPath;
    }
    const trimmed = existing.replace(/(?:\r?\n)+$/, lineEnding);
    const updated = `${trimmed}${lineEnding}${block}${lineEnding}`;
    writeContextFileSync(claudeMdPath, dedupeProviderBootstrap(updated), 'utf8');
    result.action = 'inserted';
    return result;
  }

  // Case 3: marker block exists — check whether the content matches canonical.
  const blockEndOffset = endIdx + CLAUDE_HOOK_END.length;
  const currentBlock = existing.substring(startIdx, blockEndOffset);

  if (currentBlock === block) {
    if (repaired) {
      writeContextFileSync(claudeMdPath, existing, 'utf8');
      result.action = 'updated';
      return result;
    }
    result.action = 'unchanged';
    return result;
  }

  // Block has drifted. Back up first if --force; warn-and-update otherwise
  // (the block is AIWG-managed, so we update by default; the backup is for
  // the case where an operator made deliberate edits inside the block).
  if (opts.force) {
    const backupPath = `${claudeMdPath}.bak.${new Date().toISOString().replace(/[:.]/g, '-')}`;
    writeContextFileSync(backupPath, existing, 'utf8');
    result.backupPath = backupPath;
  } else {
    result.warnings.push(
      `CLAUDE.md AIWG hook block has been modified inside the markers; updating to canonical content. Operator content outside the block is preserved.`,
    );
  }

  const updated = existing.substring(0, startIdx) + block + existing.substring(blockEndOffset);
  writeContextFileSync(claudeMdPath, dedupeProviderBootstrap(updated), 'utf8');
  result.action = 'updated';
  return result;
}
