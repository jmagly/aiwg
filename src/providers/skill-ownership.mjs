import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { sourceIdentity, sourceWithin, sourcePathApi, isStagingSource, isBackupSource } from './source-paths.mjs';

/** Identify a bundled owner independently of the installation prefix. */
export function extractFrameworkSlug(source) {
  if (typeof source !== 'string') return null;
  return source.replace(/\\/g, '/').match(/agentic\/code\/(?:frameworks|addons)\/([^/]+)\//)?.[1] ?? null;
}

function sourceSegment(source) {
  if (!source) return null;
  const normalized = source.replace(/\\/g, '/');
  return normalized.match(/(?:agentic\/code|\.aiwg)\/(?:frameworks|addons|extensions)\/.+$/)?.[0]
    ?? normalized.match(/[^/]+\/skills\/[^/]+$/)?.[0] ?? null;
}

/** Slugs survive install moves; legacy receipts fall back to source identity. */
export function sameSkillOwner(receipt, skillSource, frameworkSlug = extractFrameworkSlug(`${skillSource}/SKILL.md`)) {
  const existingSlug = receipt?.managed?.['SKILL.md']?.frameworkSlug;
  if (existingSlug && frameworkSlug) return existingSlug === frameworkSlug;
  if (receipt?.skillSource && sourceIdentity(receipt.skillSource) === sourceIdentity(skillSource)) return true;
  if (existingSlug || frameworkSlug || !receipt?.skillSource) return false;
  if (isStagingSource(receipt.skillSource) || /(?:^|[/\\])\.aiwg[/\\]/.test(skillSource)) return false;
  const segment = sourceSegment(skillSource);
  return Boolean(segment && path.basename(receipt.skillSource) === path.basename(skillSource)
    && sourceSegment(receipt.skillSource) === segment);
}

/** Recover an obsolete owner only from verified, unchanged managed bytes. */
function canHealSkillOwner(receipt, incoming, { skillDir, logicalInputPath = file => file, logicalOutputPath = file => file } = {}) {
  if (!skillDir || !receipt?.skillSource || !receipt.managed?.['SKILL.md']) return false;
  const logicalOwner = logicalInputPath(receipt.skillSource);
  const normalized = incoming.replaceAll('\\', '/');
  const addonRoot = normalized.match(/^(.*\/\.aiwg\/addons\/([^/]+))\/skills\//);
  if (!addonRoot) return false;
  const record = receipt.managed['SKILL.md'];
  let ownerId = addonRoot[2];
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(addonRoot[1], 'manifest.json'), 'utf8'));
    if (typeof manifest.id === 'string' && manifest.id) ownerId = manifest.id;
  } catch { /* legacy bundles may not have a manifest */ }
  if (record.frameworkSlug || record.owners?.some(owner => owner !== ownerId)) return false;
  if (!isStagingSource(logicalOwner)) {
    // A renamed, copied or cloned project records the same addon under its former folder.
    const segment = normalized.slice(addonRoot[1].lastIndexOf('/.aiwg/addons/'));
    const sameAddon = logicalOwner.replaceAll('\\', '/').endsWith(segment);
    if (!sameAddon && !sourceWithin(addonRoot[1], logicalOwner)) return false;
    const project = addonRoot[1].slice(0, addonRoot[1].lastIndexOf('/.aiwg/addons/'));
    // Outside this project (user scope), the recorded source may be another live project's.
    if (!(sameAddon && sourceWithin(project, logicalOutputPath(skillDir)))) try { fs.statSync(path.join(logicalOwner, 'SKILL.md')); return false; }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) return false; }
  }
  try {
    const root = fs.realpathSync(skillDir);
    const recorded = new Set(Object.keys(receipt.managed).map(relative => path.resolve(skillDir, relative)));
    for (const entry of fs.readdirSync(skillDir, { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name);
      if (entry.isDirectory()) continue;
      if (entry.isSymbolicLink()) return false;
      if (path.dirname(file) === path.resolve(skillDir) && ['.aiwg-manifest.json', '.aiwg-managed'].includes(entry.name)) continue;
      if (!recorded.has(file)) return false;
    }
    return Object.entries(receipt.managed).every(([relative, entry]) => {
      const file = path.resolve(skillDir, relative);
      return sourceWithin(skillDir, file) && file !== path.resolve(skillDir)
        && fs.lstatSync(file).isFile() && sourceWithin(root, fs.realpathSync(file))
        && entry.hash === `sha256:${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;
    });
  } catch { return false; }
}

/** Frameworks outrank addons; peers retain ownership unless explicitly forced. */
export function canDeploySkill(receipt, skillSource, opts = {}) {
  const { force = false, logicalInputPath = file => file } = opts;
  const logicalSource = logicalInputPath(skillSource);
  if (isBackupSource(logicalSource)) throw new Error(`Backup content cannot be deployed: ${logicalSource}. Use the source under .aiwg/addons/.`);
  if (isStagingSource(logicalSource)) throw new Error(`Cannot record an unmapped AIWG staging source. Redeploy from the original addon source.`);
  const logicalReceipt = receipt?.skillSource ? { ...receipt, skillSource: logicalInputPath(receipt.skillSource) } : receipt;
  const owner = logicalReceipt?.skillSource || receipt?.managed?.['SKILL.md']?.frameworkSlug;
  const incomingSlug = extractFrameworkSlug(`${logicalSource}/SKILL.md`);
  if (!owner) return true;
  if (sameSkillOwner(logicalReceipt, logicalSource, incomingSlug) || canHealSkillOwner(receipt, logicalSource, opts)) {
    if (opts.skillDir) for (const relative of Object.keys(receipt.managed || {})) opts.authorizedSkillFiles?.add(path.resolve(opts.skillDir, relative));
    return true;
  }
  const isFramework = /(?:^|\/)agentic\/code\/frameworks\//.test(logicalSource.replace(/\\/g, '/'));
  const wasAddon = /(?:^|\/)agentic\/code\/addons\//.test((logicalReceipt?.skillSource || '').replace(/\\/g, '/'));
  const replace = force || (isFramework && wasAddon);
  const winner = replace ? logicalSource : isStagingSource(owner) ? 'an obsolete AIWG staging owner (original source unavailable)' : owner;
  const advice = replace ? 'taking ownership' : 'skipped; inspect the winning source and preserve local edits before removing its receipt or choosing --force';
  console.warn(`Skill deploy collision: '${sourcePathApi(logicalSource).basename(logicalSource)}' is owned by ${winner}; ${logicalSource} ${advice}`);
  return replace;
}

/** Remove unchanged recorded files, allowing symlinks above (but never inside) the skill root. */
export function pruneRecordedSkillFiles(skillDir, managed, desired, opts = {}) {
  if (opts.copyMode ?? opts.copyStandardSkills) return;
  const root = path.resolve(skillDir);
  for (const [relative, record] of Object.entries(managed || {})) {
    const target = path.resolve(skillDir, relative);
    let action = 'preserve';
    let reason = 'modified or unverifiable managed file';
    if (desired.has(relative)) reason = 'retained managed file';
    else if (!target.startsWith(`${root}${path.sep}`)) reason = 'path outside skill directory';
    else {
      try {
        const expected = path.resolve(fs.realpathSync(skillDir), relative);
        let current = target;
        let symlink = false;
        while (current !== root) {
          if (fs.lstatSync(current).isSymbolicLink()) { symlink = true; break; }
          current = path.dirname(current);
        }
        if (symlink) reason = 'symlink preserved';
        else if (fs.realpathSync(target) === expected && fs.lstatSync(target).isFile()
          && `sha256:${createHash('sha256').update(fs.readFileSync(target)).digest('hex')}` === record?.hash) {
          action = 'remove';
          reason = 'unchanged managed file';
        }
      } catch { reason = 'missing or unreadable path; cannot verify'; }
    }
    opts.plan?.push({ path: target, action, reason });
    if (opts.dryRun || action !== 'remove') continue;
    try {
      fs.unlinkSync(target);
      let parent = path.dirname(target);
      while (parent !== root) {
        try { fs.rmdirSync(parent); } catch { break; }
        parent = path.dirname(parent);
      }
    } catch { /* Files that cannot be removed are left alone. */ }
  }
}

/** Release only the receipt's owner. Return null for foreign/unrecorded skills. */
export function releaseSkillOwnership(skillDir, owner, opts = {}) {
  if (!fs.existsSync(skillDir) || !fs.lstatSync(skillDir).isDirectory()) return null;
  const manifestPath = path.join(skillDir, '.aiwg-manifest.json');
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch { return null; }
  if (!receipt.managed?.['SKILL.md']) return null;
  const slug = receipt.managed['SKILL.md'].frameworkSlug;
  // A bundle owns every receipt whose source lies inside its root, wherever
  // its layout (plugin payloads included) puts the skill directory.
  const insideRoot = owner.sourceRoot && receipt.skillSource
    && !path.relative(path.resolve(owner.sourceRoot), path.resolve(receipt.skillSource)).startsWith('..')
    && !path.isAbsolute(path.relative(path.resolve(owner.sourceRoot), path.resolve(receipt.skillSource)));
  if (!insideRoot && (slug ? slug !== owner.frameworkSlug
    : !owner.skillSource || !sameSkillOwner(receipt, owner.skillSource, null))) return null;
  pruneRecordedSkillFiles(skillDir, receipt.managed, new Set(), opts);
  for (const target of [manifestPath, path.join(skillDir, '.aiwg-managed')]) {
    // Metadata is released even when operator files keep the directory alive.
    try {
      fs.lstatSync(target);
      opts.plan?.push({ path: path.resolve(target), action: 'remove', reason: 'ownership metadata released' });
    } catch { /* Missing metadata has nothing to remove. */ }
    if (!opts.dryRun) fs.rmSync(target, { force: true });
  }
  if (opts.dryRun) return false;
  try { fs.rmdirSync(skillDir); return true; } catch { return false; }
}

/** Deploy adds owners; only explicit removal may release a recorded owner. */
export function mergeArtifactOwnership(previous, current, owner) {
  const owners = previous?.owners || [];
  return { ...(previous?.hash === current.hash ? previous : {}), ...current, owners: [...new Set([...owners, ...(current.owners || []), owner])].sort() };
}
