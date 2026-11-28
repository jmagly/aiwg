// Preserve original bytes and receipt integrity when renaming a managed native skill.
import fs from 'node:fs';
import path from 'node:path';
import { contentHash, readSidecarManifest, writeSidecarManifest } from './base-files.mjs';

export function migrateSkillName(skills, oldName, nextName, opts = {}) {
  const old = path.join(skills, oldName);
  if (!isManagedFolder(old)) return false;
  const next = path.join(skills, nextName);
  if (fs.existsSync(next) && (!fs.lstatSync(next).isDirectory() || !fs.existsSync(path.join(next, '.aiwg-managed')))) {
    throw new Error(`Unmanaged ${next}: cannot migrate ${oldName}; move the replacement aside and refresh again.`);
  }
  const backup = path.join(next, `.aiwg-backup-${oldName}`);
  if (fs.existsSync(backup)) throw new Error(`${backup} already exists; preserve it elsewhere before migrating another steward copy.`);
  if (opts.dryRun) {
    console.log(`[dry-run] Would migrate ${old} to ${next} (original retained in .aiwg-backup-${oldName})`);
    return true;
  }
  opts.replacedSkillCopies ||= new Set();
  // Copy only absent entries; conflicting bytes remain intact in the full backup.
  const merge = (from, to) => {
    if (!fs.existsSync(to)) { fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }); return; }
    if (fs.lstatSync(from).isDirectory() && fs.lstatSync(to).isDirectory()) {
      for (const entry of fs.readdirSync(from)) merge(path.join(from, entry), path.join(to, entry));
    }
  };
  merge(old, next);
  const receipt = readSidecarManifest(next);
  let receiptChanged = false;
  const skill = path.join(next, 'SKILL.md');
  if (fs.existsSync(skill)) {
    const previous = fs.readFileSync(skill, 'utf8');
    const updated = previous.replace(/^(---\r?\n[\s\S]*?\n?)name:[^\r\n]*/u, `$1name: ${nextName}`);
    if (updated !== previous) {
      fs.writeFileSync(skill, updated);
      // Preserve the edited/unmodified distinction used by the regular copier.
      if (receipt?.managed?.['SKILL.md']?.hash === `sha256:${contentHash(previous)}`) {
        receipt.managed['SKILL.md'].hash = `sha256:${contentHash(updated)}`;
        receiptChanged = true;
      }
    }
  }
  // Migrated resources are preserved local data, not files the new source may prune.
  for (const relative of Object.keys(receipt?.managed || {})) {
    if (relative === 'SKILL.md') continue;
    const from = path.resolve(old, relative), to = path.resolve(next, relative);
    if (!from.startsWith(`${path.resolve(old)}${path.sep}`) || !to.startsWith(`${path.resolve(next)}${path.sep}`)) continue;
    if (fs.existsSync(from) && fs.existsSync(to) && fs.lstatSync(from).isFile() && fs.lstatSync(to).isFile()
      && fs.readFileSync(from).equals(fs.readFileSync(to))) {
      delete receipt.managed[relative];
      receiptChanged = true;
    }
  }
  if (receiptChanged) writeSidecarManifest(next, receipt, false);
  const preserveMoved = file => {
    opts.replacedSkillCopies?.add(path.resolve(file));
    opts.replacedSkillCopies?.add(path.resolve(opts.logicalOutputPath?.(file) || file));
  };
  const replaced = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) replaced(file);
      else {
        preserveMoved(file);
        const relative = path.relative(old, file);
        if (!['SKILL.md', '.aiwg-manifest.json', '.aiwg-managed'].includes(relative)) preserveMoved(path.join(next, relative));
      }
    }
  };
  replaced(old);
  fs.renameSync(old, backup);
  // Backups sit beneath a native skill: do not leave another loadable SKILL.md.
  const hideSkills = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) hideSkills(file);
      else if (entry.name === 'SKILL.md') {
        let archived = `${file}.original`;
        while (fs.existsSync(archived)) archived += '.original';
        fs.renameSync(file, archived);
        preserveMoved(archived);
      } else {
        preserveMoved(file);
      }
    }
  };
  hideSkills(backup);
  if (!opts.quiet) console.log(`Migrated skill ${oldName} -> ${nextName}; original retained in ${backup}`);
  return true;
}


function isManagedFolder(dir) {
  try {
    return fs.lstatSync(dir).isDirectory() && fs.lstatSync(path.join(dir, '.aiwg-managed')).isFile();
  } catch { return false; }
}

