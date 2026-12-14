// Plan retirement of receipt-verified AIWG permissions hooks without changing operator hooks.
import fs from 'node:fs/promises';
import path from 'node:path';
import { managedHookScriptState } from './managed-hook-script-state.js';

interface Entry { _aiwg_managed?: boolean; _aiwg_id?: string; command?: unknown }
interface Group { hooks?: Entry[] }
export interface RetiredHookSettings { hooks?: unknown }
const id = 'aiwg-permissions';
const owned = (entry: Entry) => entry?._aiwg_managed === true && entry._aiwg_id === id;

function groups(settings: RetiredHookSettings): Group[][] {
  const hooks = settings.hooks;
  if (Array.isArray(hooks)) return [hooks];
  return hooks && typeof hooks === 'object' ? Object.values(hooks).filter(Array.isArray) : [];
}

async function state(root: string, file: string) {
  try {
    // Neither the file nor a provider-directory symlink authorizes deleting outside this root.
    const stat = await fs.lstat(file);
    const expected = path.join(await fs.realpath(root), path.relative(root, file));
    if (!stat.isFile() || await fs.realpath(file) !== expected) return 'unreadable';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
  return managedHookScriptState(root, path.relative(root, file));
}

export async function planRetiredClaudeHooks(root: string, settings: RetiredHookSettings, warnings: string[]) {
  const candidates = ['cjs', 'js'].map(extension => path.join(root, `.claude/hooks/${id}.${extension}`));
  const states = await Promise.all(candidates.map(file => state(root, file)));
  const entries = groups(settings).flat().flatMap(group => Array.isArray(group?.hooks) ? group.hooks : []);
  const hasOwned = entries.some(owned);
  const present = states.some(value => value !== 'missing');
  const protectedFile = states.some(value => value !== undefined && value !== 'missing');
  let localReference = false;
  try {
    localReference = (await fs.readFile(path.join(root, '.claude/settings.local.json'), 'utf8')).includes(id);
  } catch (error) {
    // An unreadable local override could still reference the file; keep it for review.
    localReference = (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  // An untagged registration is operator content even if it references this script.
  const operatorReference = entries.some(entry => !owned(entry) && typeof entry?.command === 'string'
    && entry.command.includes(id));
  if ((present || hasOwned) && (protectedFile || operatorReference || localReference)) {
    warnings.push('Kept aiwg-permissions file and settings entry because they are edited or ownership cannot be verified.');
    return { changed: false, files: [] as string[] };
  }
  for (const list of groups(settings)) {
    for (let i = list.length - 1; i >= 0; i--) {
      const group = list[i];
      if (!Array.isArray(group?.hooks) || !group.hooks.some(owned)) continue;
      group.hooks = group.hooks.filter(entry => !owned(entry));
      if (!group.hooks.length) list.splice(i, 1);
    }
  }
  return { changed: hasOwned, files: candidates.filter((_, index) => states[index] === undefined) };
}

/** Called only after the settings write succeeds, so a deleted script has no managed registration. */
export async function deleteRetiredClaudeHooks(root: string, files: string[], warnings: string[]) {
  for (const file of files) {
    if (await state(root, file) === undefined) await fs.unlink(file);
    else warnings.push(`Kept ${file} because it changed during hook retirement.`);
  }
}
