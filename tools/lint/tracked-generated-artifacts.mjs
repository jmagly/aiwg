#!/usr/bin/env node
import { boundedExecFileSync } from '../../src/process/bounded-child-process.mjs';

const forbiddenPrefixes = [
  'coverage/',
  'dist/',
  'build/',
  'node_modules/',
  'test-output/',
  'test-results/',
  '.agents/',
  '.claude/', // Includes Desktop launch.json and session worktrees/.
  '.codex/',
  '.cursor/',
  '.factory/',
  '.opencode/',
  '.warp/',
  '.windsurf/',
  '.hermes/',
  '.devin/',
  '.aiwg/.index/',
  '.aiwg/.storage-cache/',
  '.rlm-prep/',
];

const forbiddenFiles = new Set([
  '.worktreeinclude', // Local worktree-copy policy; AIWG deliberately does not emit it.
  'opencode.json',
  '.hermes.md',
  'tenants.json',
]);

const allowPrefixes = [
  // Tracked static docs assets. See docs/generated-output-policy.md.
  'docs/.public/',
];

function gitLsFiles() {
  return boundedExecFileSync('git', ['ls-files'], 'quick', { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

const violations = gitLsFiles().filter((file) => {
  if (allowPrefixes.some((prefix) => file.startsWith(prefix))) return false;
  if (forbiddenFiles.has(file)) return true;
  return forbiddenPrefixes.some((prefix) => file === prefix.slice(0, -1) || file.startsWith(prefix));
});

if (violations.length) {
  console.error('[tracked-generated-artifacts] Generated/cache/provider outputs are tracked:');
  for (const file of violations) console.error(`  - ${file}`);
  console.error('\nMove the file to canonical source, add a documented allowlist entry, or stop tracking it.');
  process.exit(1);
}

console.log('[tracked-generated-artifacts] OK — no tracked generated/cache/provider output paths found');
