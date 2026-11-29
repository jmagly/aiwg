// Recommend removal only when an installed bundle owns removable startup skills.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseFrontmatter } from '../agents/providers/base-frontmatter.mjs';
import { importImpl } from '../_resolve-impl.mjs';

const { frameworkRegistryId } = await importImpl(import.meta.url, 'config/framework-aliases.js');
const isKernel = text => ['true', true].includes(parseFrontmatter(text).metadata.kernel);

export async function claudeSkillRemediation(skillsDir, deployments) {
  const removableOwners = new Set();
  const entries = await fs.readdir(skillsDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(skillsDir, entry.name);
    try {
      const file = path.join(dir, 'SKILL.md');
      if (!(await fs.lstat(file)).isFile()) continue;
      const text = await fs.readFile(file, 'utf8');
      if (!parseFrontmatter(text).metadata.name || isKernel(text)) continue;
      const receipt = JSON.parse(await fs.readFile(path.join(dir, '.aiwg-manifest.json'), 'utf8'));
      const record = receipt.managed?.['SKILL.md'];
      if (record?.kind === 'pr-steward-guidance') continue;
      const digest = `sha256:${createHash('sha256').update(text).digest('hex')}`;
      if (record?.hash !== digest) continue; // Removal preserves operator edits.
      if (receipt.skillSource && isKernel(await fs.readFile(path.join(receipt.skillSource, 'SKILL.md'), 'utf8'))) continue;
      const owners = [...new Set((record.owners ?? (record.frameworkSlug ? [record.frameworkSlug] : []))
        .map(frameworkRegistryId))];
      // Shared skills survive removal of one bundle, so that is not a budget fix.
      if (owners.length === 1 && owners[0] !== 'all') removableOwners.add(owners[0]);
    } catch { /* Unverifiable files cannot justify a removal recommendation. */ }
  }

  const commands = new Set();
  for (const [key, installed] of deployments) {
    const userScope = key.startsWith('user:');
    const id = userScope ? key.slice(5) : key;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || id === 'all') continue;
    if (!installed?.deployedTo?.claude || !removableOwners.has(frameworkRegistryId(id))) continue;
    commands.add(`\`aiwg remove ${id} --provider claude${userScope ? ' --scope user' : ''}\``);
  }
  return [
    'disable unused startup skills with /skills in Claude Code or shorten their descriptions',
    ...(commands.size ? [`or remove an unused installed bundle contributing startup skills: ${[...commands].sort().join(', ')}`] : []),
    'use `aiwg list --deployed` to inspect the startup-visible set',
  ];
}
