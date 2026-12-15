// Guard Claude's native namespace and retire managed PR Steward instruction folders.
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { migrateSkillName } from './base-skill-migration.mjs';
import { parseFrontmatter } from './base-frontmatter.mjs';
import { skillMatchesProvider } from './base-models-platforms.mjs';
import { isPrStewardGuidance } from './claude-pr-steward.mjs';
import { normalizeSkillFrontmatter } from './skill-frontmatter.mjs';
import { readSidecarManifest } from './base-files.mjs';
import { stagedSkillOptions } from './staged-skill-context.mjs';
import { isAiwgSkillCopy, isAiwgSkillSource, migrateClaudeOwnedSkills } from './claude-skill-ownership.mjs';

const inventory = JSON.parse(fs.readFileSync(new URL('./claude-builtins.json', import.meta.url), 'utf8'));
export const CLAUDE_BUILTINS = new Set([...inventory.bundledSkills, ...inventory.unshadowableCommands, ...inventory.reservedFolders]);
export const CLAUDE_UNSHADOWABLE_COMMANDS = new Set(inventory.unshadowableCommands);
// Project skills with these names load and run instead of the built-in command.
export const CLAUDE_OVERRIDABLE_LOCAL_COMMANDS = new Set(inventory.overridableLocalCommands);
export const CLAUDE_UNVERIFIED_LOCAL_COMMANDS = new Set(inventory.unverifiedLocalCommands);
export const CLAUDE_RESERVED_FOLDERS = new Set(inventory.reservedFolders);
const SKILL_DEPLOY_NAMES = new Map(Object.entries(inventory.skillDeployNames));
const STEWARD = 'aiwg-steward-routing';
function metadata(content) {
  return yaml.load(parseFrontmatter(content).frontmatter || '') || {};
}
function assertAvailable(name, source) {
  if (CLAUDE_BUILTINS.has(String(name).toLowerCase())) {
    throw new Error(`Claude Code built-in /${name} collides with ${source}; rename it or declare a non-reserved skill alias before deployment.`);
  }
}
export function validateClaudeCommands(files) {
  for (const file of files) {
    assertAvailable(path.basename(file, path.extname(file)), file);
    assertAvailable(metadata(fs.readFileSync(file, 'utf8')).name, file);
  }
}
export function resolveClaudeSkillName(dir, opts = {}) {
  const file = path.join(dir, 'SKILL.md');
  const content = normalizeSkillFrontmatter(fs.readFileSync(file, 'utf8'), opts.logicalInputPath?.(file) || file);
  const slug = path.basename(dir);
  const deployName = CLAUDE_OVERRIDABLE_LOCAL_COMMANDS.has(slug.toLowerCase()) && !isAiwgSkillSource(dir, opts)
    ? slug : SKILL_DEPLOY_NAMES.get(slug.toLowerCase()) || slug;
  if (!skillMatchesProvider(content, 'claude')) return slug;
  const data = metadata(content);
  if (!CLAUDE_BUILTINS.has(slug.toLowerCase()) && !CLAUDE_BUILTINS.has(String(data.name).toLowerCase())) {
    const mapped = deployName;
    assertAvailable(mapped, dir);
    return mapped;
  }
  const alias = [data.name, ...(Array.isArray(data.aliases) ? data.aliases : [])].find(name =>
    typeof name === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(name) && !CLAUDE_BUILTINS.has(name));
  if (alias) return alias;
  const mapped = deployName !== slug && deployName;
  if (mapped) { assertAvailable(mapped, dir); return mapped; }
  assertAvailable(slug, dir);
  assertAvailable(data.name, dir);
  return slug;
}
export function claudeKernelNames(names) {
  // Keep the source slug too: namespace-only, unmarked operator copies are not migrations.
  if (names == null) return names;
  const aliases = [...names].flatMap(name => SKILL_DEPLOY_NAMES.get(name) || []);
  return [...new Set([...names, ...aliases, STEWARD, ...CLAUDE_RESERVED_FOLDERS, ...CLAUDE_OVERRIDABLE_LOCAL_COMMANDS])];
}
export function prepareClaudeSkills(dirs, standard, kernel, opts, transform) {
  opts = stagedSkillOptions(kernel || standard, opts);
  // Validate the entire batch before any writes, including index-only skills.
  const names = new Map(dirs.map(dir => [dir, resolveClaudeSkillName(dir, opts)]));
  const renamed = new Set([...names].filter(([dir, name]) => name !== path.basename(dir)).map(([, name]) => name));
  migrateClaudeReservedSkills(kernel, opts);
  migrateClaudeReservedSkills(standard, opts);
  migrateClaudeOwnedSkills(names, [kernel, standard], opts);
  return { ...opts, resolveSkillName: dir => names.get(dir), transformSkillMd: (content, options) => {
    const name = options.skillName;
    const rendered = name && (renamed.has(name) || CLAUDE_BUILTINS.has(String(metadata(content).name).toLowerCase()))
      ? content.replace(/^(---\r?\n[\s\S]*?\n?)name:[^\r\n]*/u, `$1name: ${name}`) : content;
    return transform(rendered);
  } };
}

export function migrateClaudeSteward(skills, opts = {}) {
  return migrateSkillName(skills, 'steward', STEWARD, opts);
}

// Finalize user-scope legacy copies only after staged project writes are promoted.
export function migrateClaudeSkillCopies(skills, opts = {}) {
  if (!fs.existsSync(skills)) return;
  const names = new Map();
  for (const entry of fs.readdirSync(skills, { withFileTypes: true })) {
    if (!entry.isDirectory() || !CLAUDE_OVERRIDABLE_LOCAL_COMMANDS.has(entry.name)
      || !isAiwgSkillCopy(path.join(skills, entry.name))) continue;
    const source = readSidecarManifest(path.join(skills, entry.name))?.skillSource;
    if (!source || !isAiwgSkillSource(source, opts)) {
      console.warn(`Notice: Claude Code skill alias: ${path.join(skills, entry.name)}: kept, because AIWG cannot confirm it made this copy. Typing /${entry.name} runs it instead of Claude Code's command.`);
      continue;
    }
    names.set(source, resolveClaudeSkillName(source, opts));
  }
  migrateClaudeOwnedSkills(names, [skills], opts);
}

function isManagedFolder(dir) {
  try {
    return fs.lstatSync(dir).isDirectory() && fs.lstatSync(path.join(dir, '.aiwg-managed')).isFile();
  } catch { return false; }
}

export function migrateClaudeReservedSkills(skills, opts = {}) {
  if (!skills) return;
  for (const name of CLAUDE_RESERVED_FOLDERS) {
    const old = path.join(skills, name);
    if (!fs.existsSync(old)) continue;
    if (name === 'steward' && isPrStewardGuidance(old)) continue;
    if (!isManagedFolder(old)) {
      opts.claudeReservedNotices ||= new Set();
      if (!opts.claudeReservedNotices.has(old)) {
        console.warn(`Notice: Claude Code's built-in /steward (PR Steward) reads ${opts.logicalOutputPath?.(path.join(old, 'SKILL.md')) || path.join(old, 'SKILL.md')}; unmanaged guidance left untouched.`);
        opts.claudeReservedNotices.add(old);
      }
      continue;
    }
    if (name === 'steward') {
      try { migrateClaudeSteward(skills, opts); }
      catch (error) {
        // A blocked rename must not leave managed PR instructions at a reserved path.
        if (isManagedFolder(old)) archiveReservedFolder(old, skills, name, opts);
        throw error;
      }
      continue;
    }
    // No AIWG babysit skill exists: archive the legacy folder outside native skills.
    archiveReservedFolder(old, skills, name, opts);
  }
}

function archiveReservedFolder(old, skills, name, opts) {
  const archives = path.join(path.dirname(skills), '.aiwg-reserved-skill-backups');
  let backup = path.join(archives, name);
  for (let index = 1; fs.existsSync(backup); index++) backup = path.join(archives, `${name}-${index}`);
  if (opts.dryRun) {
    console.log(`[dry-run] Would archive reserved Claude folder ${old} to ${backup}`);
    return;
  }
  opts.replacedSkillCopies ||= new Set();
  const preserve = file => {
    opts.replacedSkillCopies.add(path.resolve(file));
    opts.replacedSkillCopies.add(path.resolve(opts.logicalOutputPath?.(file) || file));
  };
  const walk = (dir, visit) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file, visit);
      else visit(file);
    }
  };
  walk(old, preserve);
  fs.mkdirSync(archives, { recursive: true });
  fs.renameSync(old, backup);
  walk(backup, file => {
    if (path.basename(file) === 'SKILL.md') {
      let archived = `${file}.original`;
      while (fs.existsSync(archived)) archived += '.original';
      fs.renameSync(file, archived);
      preserve(archived);
    } else preserve(file);
  });
  if (!opts.quiet) console.log(`Archived reserved Claude folder ${old} to ${backup}`);
}
