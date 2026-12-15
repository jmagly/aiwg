// Restrict Claude's optional aliases and legacy migrations to known AIWG package corpora.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSidecarManifest } from './base-files.mjs';
import { sameSkillOwner } from './base-runtime.mjs';
import { migrateSkillName } from './base-skill-migration.mjs';
import { removeSkillCopy } from './skill-copy-prune.mjs';

// Other renamed skills (schedule, run, steward) have their own migration.
const OVERRIDABLE = new Set(JSON.parse(fs.readFileSync(new URL('./claude-builtins.json', import.meta.url), 'utf8')).overridableLocalCommands);
const corpus = fileURLToPath(new URL('../../../agentic/code/', import.meta.url));
function within(root, source) {
  const relative = path.relative(root, source);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
export function isAiwgSkillSource(source, opts = {}) {
  try {
    const real = fs.realpathSync(opts.logicalInputPath?.(source) || source);
    try { if (within(fs.realpathSync(corpus), real)) return true; } catch { /* separate installation */ }
    // Receipts can point at a previous package prefix. Verify its package identity,
    // provider entrypoint and corpus boundary instead of trusting a path substring.
    let directory = path.dirname(real);
    while (true) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
        if (['aiwg', '@aiwg/cli'].includes(pkg.name)
          && fs.statSync(path.join(directory, 'tools/agents/providers/claude.mjs')).isFile()
          && within(fs.realpathSync(path.join(directory, 'agentic/code')), real)) return true;
      } catch { /* ordinary project or non-package ancestor */ }
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    return false;
  } catch { return false; }
}

/** A folder without any AIWG marker is the user's own skill: leave it alone, and say nothing. */
export function isAiwgSkillCopy(dir) {
  if (fs.existsSync(path.join(dir, '.aiwg-managed')) || readSidecarManifest(dir)) return true;
  // Copies from early releases carry only the namespace in their header.
  try { return /^---\r?\n(?:(?!---).*\r?\n)*?namespace:\s*aiwg\s*\r?\n/.test(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')); } catch { return false; }
}

function corpusPath(source) {
  const marker = '/agentic/code/', normalized = source.split(path.sep).join('/'), at = normalized.lastIndexOf(marker);
  return at < 0 ? null : normalized.slice(at + marker.length);
}

function ownedReceipt(receipt, source, opts) {
  const logical = opts.logicalInputPath || (file => file);
  const record = receipt?.managed?.['SKILL.md'];
  return record?.source === 'bundled' && /^sha256:[a-f0-9]{64}$/.test(record.hash || '')
    && Boolean(receipt.skillSource) && (fs.existsSync(logical(receipt.skillSource))
      ? isAiwgSkillSource(receipt.skillSource, opts)
        && sameSkillOwner({ ...receipt, skillSource: logical(receipt.skillSource) }, logical(source))
      // The installation that made this copy is gone, for example after changing Node versions.
      // Only AIWG writes a `bundled` record, so its bundle and corpus path identify the same skill.
      : corpusPath(receipt.skillSource) !== null && corpusPath(receipt.skillSource) === corpusPath(logical(source)));
}

export function migrateClaudeOwnedSkills(names, roots, opts) {
  for (const [source, name] of names) {
    const previous = path.basename(source);
    if (name === previous || !OVERRIDABLE.has(previous) || !isAiwgSkillSource(source, opts)) continue;
    for (const root of new Set(roots.filter(Boolean))) {
      const next = path.join(root, name);
      if (fs.existsSync(next) && !ownedReceipt(readSidecarManifest(next), source, opts)) {
        // Index-only deployments write no copy, so the user's folder is not in the way.
        // `copyMode` is also set for those runs, so it cannot tell them apart.
        if (opts.copyStandardSkills !== true) continue;
        const destination = opts.logicalOutputPath?.(next) || next;
        throw new Error(`${destination} was not made by AIWG, which now uses the name ${name} for its ${previous} skill (alias destination has no matching ownership receipt). Nothing was overwritten. Rename or move that folder, then run the command again.`);
      }
      const old = path.join(root, previous);
      if (!fs.existsSync(old) || !isAiwgSkillCopy(old)) continue;
      const receipt = readSidecarManifest(old);
      if (!ownedReceipt(receipt, source, opts)) {
        console.warn(`Notice: Claude Code skill alias: ${opts.logicalOutputPath?.(old) || old}: kept, because AIWG cannot confirm it made this copy. Typing /${previous} runs it instead of Claude Code's command. AIWG's current version is /${name}.`);
        continue;
      }
      // Reuse receipt/hash checks without deleting anything. Edited and unrecorded files stay.
      if (!removeSkillCopy(old, { ...opts, dryRun: true, copyMode: false, copyStandardSkills: false })) {
        console.warn(`Notice: Claude Code skill alias: ${opts.logicalOutputPath?.(old) || old}: kept, because it has changes or files AIWG did not make. Typing /${previous} runs it instead of Claude Code's command. AIWG's current version is /${name}.`);
        continue;
      }
      if (fs.existsSync(next)
        && !removeSkillCopy(next, { ...opts, dryRun: true, copyMode: false, copyStandardSkills: false })) {
        const destination = opts.logicalOutputPath?.(next) || next;
        throw new Error(`Edited Claude skill alias destination ${destination}: updating would overwrite your changes with the older ${previous} copy. Move one of the two folders aside, then run the command again.`);
      }
      if (!migrateSkillName(root, previous, name, opts)) {
        console.warn(`Notice: Claude Code skill alias: ${opts.logicalOutputPath?.(old) || old}: kept, because its AIWG marker is missing. AIWG's current version is /${name}.`);
      }
    }
  }
}
