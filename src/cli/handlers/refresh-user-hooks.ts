import { authorizeHookInstallation, type HookInstallationOptions } from '../hook-installation-plan.js';
// Migrate only existing legacy user hook registrations, preserving operator settings.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { managedClaudeHooks } from '../../extensions/claude-hooks-installer.js';
import { managedMuseHooks } from '../../extensions/muse-managed-hooks.js';
import { planRetiredClaudeHooks, deleteRetiredClaudeHooks } from '../../extensions/retired-claude-hooks.js';
import { managedHookScriptState } from '../../extensions/managed-hook-script-state.js';
import { isUnguardedUserHookCommand } from '../../extensions/verified-hook-command.js';
import { CLAUDE_HOOK_EVENTS } from '../../extensions/claude-hook-definitions.js';
import { captureDeploymentOutputs, recordDeploymentOutputs } from '../../providers/deployment-ownership.mjs';
import * as ui from '../ui.js';

function relativeCommand(command: unknown): string | undefined {
  if (typeof command !== 'string') return;
  const match = /^node\s+(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+(start|stop))?\s*$/.exec(command);
  if (!match) return;
  const script = (match[1] || match[2] || match[3]).replace(/\\/g, '/').replace(/\.js$/, '.cjs');
  return `node ${script}${match[4] ? ` ${match[4]}` : ''}`;
}

export async function refreshUserHooks(options: {
  frameworkRoot: string; provider: string; dryRun: boolean; quiet: boolean;
} & HookInstallationOptions): Promise<void> {
  const { frameworkRoot, provider, dryRun, quiet } = options;
  if (!['claude', 'muse'].includes(provider)) return;
  const home = os.homedir();
  const directory = path.join(home, `.${provider}`);
  const file = path.join(directory, provider === 'claude' ? 'settings.json' : 'hooks.json');
  let doc;
  try { doc = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const sidecarFile = path.join(directory, '.aiwg-hooks.json');
  let sidecar: { version: number; hooks: any[] } = { version: 1, hooks: [] };
  if (provider === 'muse') {
    try { sidecar = JSON.parse(await fs.readFile(sidecarFile, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (!Array.isArray(sidecar.hooks)) throw new Error(`${sidecarFile}: invalid hook receipt`);
  }
  const warnings: string[] = [];
  const retired = provider === 'claude' ? await planRetiredClaudeHooks(home, doc, warnings) : { changed: false, files: [] };
  for (const warning of warnings) ui.warn(warning);
  const source = path.join(frameworkRoot, 'agentic/code/addons/aiwg-hooks/hooks');
  const files = await fs.readdir(source);
  const canonical = provider === 'claude'
    ? managedClaudeHooks(files, home, source, 'user').map((hook, i) => ({ ...hook,
      args: CLAUDE_HOOK_EVENTS.find(entry => entry.event === hook.event)!.args,
      relativeCommand: managedClaudeHooks(files)[i].command }))
    : managedMuseHooks(home, await fs.readFile(path.join(source, 'aiwg-prompt-discovery.cjs')), 'user')
      .filter(hook => hook.id === 'aiwg-prompt-discovery').map(hook => ({ event: hook.event,
        hookId: hook.id, args: [], script: '.muse/hooks/aiwg-prompt-discovery.cjs', command: hook.group.hooks[0].command,
        relativeCommand: 'node .muse/hooks/aiwg-prompt-discovery.cjs' }));
  const scripts = new Map<string, Buffer>();
  let count = 0;
  for (const hook of canonical) {
    const groups = doc.hooks?.[hook.event];
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      for (const entry of Array.isArray(group?.hooks) ? group.hooks : []) {
        if (entry?.type !== 'command' || entry.command === hook.command) continue;
        const recorded = provider === 'claude'
          ? entry._aiwg_managed === true && entry._aiwg_id === hook.hookId
          : sidecar.hooks.some(record => record?.id === hook.hookId && record.event === hook.event
            && (record.group?.matcher || '') === (group.matcher || '')
            && record.group?.hooks?.some((item: any) => item?.type === 'command' && item.command === entry.command));
        if (relativeCommand(entry.command) !== hook.relativeCommand
          && !(recorded && isUnguardedUserHookCommand(entry.command, hook.command, hook.script, hook.args))) continue;
        if (provider === 'muse') {
          // Keep Muse's existing command-based ownership receipt in sync with migration.
          const receipt = sidecar.hooks.find(record => record?.id === hook.hookId && record.event === hook.event
            && (record.group?.matcher || '') === (group.matcher || '')
            && record.group?.hooks?.some((item: any) => item?.command === entry.command));
          const managedGroup = { ...(group.matcher === undefined ? {} : { matcher: group.matcher }),
            hooks: [{ ...entry, command: hook.command }] };
          if (receipt) receipt.group = managedGroup;
          else sidecar.hooks.push({ id: hook.hookId, event: hook.event, group: managedGroup });
        }
        entry.command = hook.command;
        scripts.set(hook.script, await fs.readFile(path.join(source, path.basename(hook.script))));
        count++;
      }
    }
  }
  if (!count && !retired.changed && !retired.files.length) return;
  // Validate every script before making any writes or blessing a new digest.
  for (const [script, bytes] of scripts) {
    const state = await managedHookScriptState(home, script, bytes);
    if (state === 'operator-edited' || state === 'unreadable') throw new Error(`${script}: kept (${state}); user hook migration needs review`);
  }
  await authorizeHookInstallation(options.authorizationProject ?? process.cwd(), 'refresh-user-hooks', [
    ...retired.files.map(file => ({ file, operation: 'delete' as const })),
    ...[...scripts].map(([script, content]) => ({ file: path.join(home, script), content })),
    { file, content: JSON.stringify(doc, null, 2) + '\n' }, { file, operation: 'backup' },
    ...(provider === 'muse' ? [{ file: sidecarFile, content: JSON.stringify(sidecar, null, 2) + '\n' }] : []),
    { file: path.join(directory, '.aiwg-manifest.json'), operation: 'record-ownership' },
  ], options);
  if (dryRun) {
    if (!quiet) ui.info(`Would anchor ${count} ${provider} user hook(s) — ${file} (with backup)`);
    return;
  }
  const before = captureDeploymentOutputs([directory]);
  const backup = `${file}.bak.${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await fs.copyFile(file, backup, fs.constants.COPYFILE_EXCL);
  for (const [script, bytes] of scripts) {
    const target = path.join(home, script);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
  }
  const temporary = `${file}.tmp.${process.pid}`;
  try {
    if (provider === 'muse') await fs.writeFile(sidecarFile, JSON.stringify(sidecar, null, 2) + '\n');
    await fs.writeFile(temporary, JSON.stringify(doc, null, 2) + '\n');
    await fs.rename(temporary, file);
    const removalWarnings: string[] = [];
    await deleteRetiredClaudeHooks(home, retired.files, removalWarnings);
    for (const warning of removalWarnings) ui.warn(warning);
  } finally { await fs.rm(temporary, { force: true }); }
  recordDeploymentOutputs(before, [directory], { frameworkSlug: 'aiwg-hooks',
    writtenFiles: [file, ...(provider === 'muse' ? [sidecarFile] : []), ...[...scripts.keys()].map(script => path.join(home, script))] });
  if (!quiet) ui.info(`Anchored ${count} ${provider} user hook(s) — backup: ${backup}`);
}

/** Run the user-hook migration without letting a review-needed hook abort `aiwg refresh`. */
export async function refreshUserHooksOrWarn(options: Parameters<typeof refreshUserHooks>[0],
  migrate: typeof refreshUserHooks = refreshUserHooks): Promise<string | undefined> {
  try {
    await migrate(options);
    return undefined;
  } catch (error) {
    const message = `User hook migration skipped: ${error instanceof Error ? error.message : String(error)}`;
    ui.warn(message);
    return message;
  }
}
