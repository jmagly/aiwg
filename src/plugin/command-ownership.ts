// Preserve source skill ownership when emitting command wrappers and prompts.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { extractFrameworkSlug, mergeArtifactOwnership } from '../providers/skill-ownership.mjs';

export async function recordManagedCommands(
  targetDir: string,
  entries: { filename: string; content: string; sourcePath: string }[],
  version: string,
  source: string,
): Promise<void> {
  if (!entries.length) return;
  const sidecarPath = path.join(targetDir, '.aiwg-manifest.json');
  let receipt: { managed: Record<string, any> } = { managed: {} };
  try { receipt = JSON.parse(await fs.readFile(sidecarPath, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  for (const entry of entries) {
    let skill;
    try { skill = JSON.parse(await fs.readFile(path.join(path.dirname(entry.sourcePath), '.aiwg-manifest.json'), 'utf8')); }
    catch { /* Canonical sources may not be deployed skills. */ }
    const sourceEntry = skill?.managed?.['SKILL.md'];
    const owners = sourceEntry?.owners || [sourceEntry?.frameworkSlug
      || extractFrameworkSlug(`${skill?.skillSource}/SKILL.md`) || extractFrameworkSlug(entry.sourcePath) || source];
    const record = { hash: `sha256:${createHash('sha256').update(entry.content).digest('hex')}`,
      source, version, kind: 'skill-command', sourcePath: entry.sourcePath,
      frameworkSlug: sourceEntry?.frameworkSlug || extractFrameworkSlug(`${skill?.skillSource}/SKILL.md`) || extractFrameworkSlug(entry.sourcePath) || owners[0] };
    receipt.managed[entry.filename] = owners.reduce((current: any, owner: string) =>
      mergeArtifactOwnership(receipt.managed[entry.filename], current, owner), record);
  }
  await fs.writeFile(sidecarPath, `${JSON.stringify(receipt, null, 2)}\n`);
}

// Retire unchanged generated wrappers when their native command name is reserved.
export async function retireManagedSkillCommand(targetDir: string, filename: string, dryRun = false): Promise<void> {
  const sidecar = path.join(targetDir, '.aiwg-manifest.json'), file = path.join(targetDir, filename);
  let receipt, bytes;
  try {
    const metadata = await fs.lstat(sidecar), stat = await fs.lstat(file);
    if (!metadata.isFile() || metadata.nlink !== 1 || !stat.isFile() || stat.nlink !== 1) return;
    receipt = JSON.parse(await fs.readFile(sidecar, 'utf8'));
    bytes = await fs.readFile(file);
  } catch { return; }
  const record = receipt.managed?.[filename];
  if (record?.kind !== 'skill-command') return;
  if (record.hash !== `sha256:${createHash('sha256').update(bytes).digest('hex')}`) {
    console.warn(`${file}: kept (operator-edited or unverifiable reserved command); rename it before using the built-in command.`);
    return;
  }
  if (dryRun) {
    console.warn(`[dry-run] Would retire reserved generated command ${file}`);
    return;
  }
  await fs.unlink(file);
  delete receipt.managed[filename];
  await fs.writeFile(sidecar, `${JSON.stringify(receipt, null, 2)}\n`);
  console.warn(`Retired reserved generated command ${file}`);
}
