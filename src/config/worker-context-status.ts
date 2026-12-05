/** Check deployed worker bootstrap files against the provider's rule format. */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { getProviderArtifactPathStrings, getProviderDefinition } from '../providers/provider-definitions.js';

/** Complete managed sections are required; a bootstrap marker alone is insufficient. */
function ruleSection(content: string, owner: string): string {
  return content.match(new RegExp(`<!--\\s*AIWG:${owner}:start\\s*-->([\\s\\S]*?)<!--\\s*AIWG:${owner}:end\\s*-->`))?.[1].trim() ?? '';
}
function readNonempty(file: string): string {
  try { return readFileSync(file, 'utf8').trim(); } catch { return ''; }
}
function hasRuleBootstrap(content: string, workdir: string, provider: string, rulesDir: string | null, extension: string): boolean {
  // Older complete inline deployments remain usable during migration.
  if (ruleSection(content, 'rule-startup')) return true;
  const hook = ruleSection(content, `rule-hook-${provider}`);
  if (!ruleSection(content, 'rule-core') || !rulesDir) return false;
  const entry = path.join(rulesDir, `RULES-INDEX${extension}`);
  if (!hook.includes(`\`${entry.replaceAll('\\', '/')}\``)) return false;
  return hasRuleIndex(workdir, entry, extension);
}
function hasRuleIndex(workdir: string, entry: string, extension: string): boolean {
  const indexFile = path.resolve(workdir, entry);
  const index = readNonempty(indexFile);
  if (!index) return false;
  return [...index.matchAll(/\]\(\.\/([^)]*)\)/g)]
    .filter(match => match[1].endsWith(extension))
    .every(match => Boolean(readNonempty(path.resolve(path.dirname(indexFile), match[1]))));
}

export interface WorkerContextBootstrapStatus {
  present: boolean;
  missing: string[];
}

/**
 * Check that a worker workdir already carries one provider's bootstrap:
 * the kernel artifact dirs (`use all` writes kernel skills, rules,
 * behaviors — never the full agent/command surface), Cursor's native MDC
 * index, and AGENTS.md rule sections where deployment writes those hooks.
 */
export function workerContextBootstrapStatus(
  { workdir, provider }: { workdir: string; provider: string },
): WorkerContextBootstrapStatus {
  const missing: string[] = [];
  const definition = getProviderDefinition(provider);
  if (!definition) {
    return { present: false, missing: [`unknown provider '${provider}'`] };
  }
  const paths = getProviderArtifactPathStrings(provider);
  const kernelDirs = [
    definition.paths.kernelSkills,
    paths?.rules ?? null,
    paths?.behaviors ?? null,
  ].filter((dir): dir is string => typeof dir === 'string' && dir.length > 0);
  const requiredDirs = kernelDirs.length > 0
    ? kernelDirs
    : Object.values(paths ?? {}).filter((dir): dir is string => typeof dir === 'string' && dir.length > 0);
  for (const dir of [...new Set(requiredDirs)]) {
    const absolute = path.isAbsolute(dir) ? dir : path.join(workdir, dir);
    let entries: string[] | null = null;
    try {
      entries = readdirSync(absolute);
    } catch {
      entries = null;
    }
    if (!entries || entries.length === 0 || (dir === paths?.rules &&
      !entries.some(name => /\.(md|mdc)$/.test(name) && readNonempty(path.join(absolute, name))))) {
      missing.push(`provider dir '${dir}'`);
    }
  }
  const extension = definition.adapters.ruleFormat === 'mdc' ? '.mdc' : '.md';
  // projectStartup deliberately omits hooks for Cursor and Claude: native
  // rules carry their core contracts. Keep AGENTS hooks for Codex/Muse/Devin.
  if (definition.id === 'cursor' && paths?.rules) {
    const entry = path.join(paths.rules, `RULES-INDEX${extension}`);
    if (!hasRuleIndex(workdir, entry, extension)) missing.push(`rules index '${entry}' or linked rules`);
  } else if ((definition.context?.bootstrapTargets ?? []).includes('AGENTS.md')) {
    let content: string | null = null;
    try {
      content = readFileSync(path.join(workdir, 'AGENTS.md'), 'utf8');
    } catch {
      content = null;
    }
    if (!content || !hasRuleBootstrap(content, workdir, definition.id, paths?.rules ?? null, extension)) {
      missing.push('AGENTS.md rule sections');
    }
  }
  return { present: missing.length === 0, missing };
}

