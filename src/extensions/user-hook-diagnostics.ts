// Report legacy cwd-relative user hook commands without reading credentials or writing config.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { WorkspaceContextDiagnostic } from '../smiths/context-pipeline/workspace-context-shared.js';
import { userHookDeferral } from './verified-hook-command.js';
import { CLAUDE_HOOK_EVENTS } from './claude-hook-definitions.js';

function hasHook(doc: any, event: string, id: string, guard = '', records?: any[]): boolean {
  const groups = doc?.hooks?.[event];
  return Array.isArray(groups) && groups.some(group => Array.isArray(group?.hooks) && group.hooks.some((hook: any) =>
    hook?.type === 'command' && (records ? records.some(record => record?.event === event && record.id === id
      && (record.group?.matcher || '') === (group.matcher || '')
      && record.group?.hooks?.some((entry: any) => entry?.type === 'command' && entry.command === hook.command))
      : hook._aiwg_managed === true && hook._aiwg_id === id)
    && typeof hook.command === 'string' && hook.command.trim()
    && (!guard || !hook.command.includes(guard))));
}

async function museRecords(root: string): Promise<any[]> {
  try {
    const records = JSON.parse(await fs.readFile(path.join(root, '.muse/.aiwg-hooks.json'), 'utf8')).hooks;
    return Array.isArray(records) ? records : [];
  } catch { return []; }
}

export async function diagnoseUserHookCommands(projectRoot?: string): Promise<WorkspaceContextDiagnostic[]> {
  const diagnostics: WorkspaceContextDiagnostic[] = [];
  for (const provider of ['claude', 'muse']) {
    const file = path.join(os.homedir(), `.${provider}`, provider === 'claude' ? 'settings.json' : 'hooks.json');
    let doc;
    try { doc = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch { continue; } // Existing config diagnostics own unreadable documents.
    if (projectRoot && path.resolve(projectRoot) !== path.resolve(os.homedir())) {
      try {
        const projectFile = path.join(projectRoot, `.${provider}`, provider === 'claude' ? 'settings.json' : 'hooks.json');
        const project = JSON.parse(await fs.readFile(projectFile, 'utf8'));
        const events = provider === 'claude' ? CLAUDE_HOOK_EVENTS : [{ event: 'UserPromptSubmit',
          id: 'aiwg-prompt-discovery', relative: '.muse/hooks/aiwg-prompt-discovery.cjs', args: [] }];
        const userRecords = provider === 'muse' ? await museRecords(os.homedir()) : undefined;
        const projectRecords = provider === 'muse' ? await museRecords(projectRoot) : undefined;
        for (const hook of events) {
          if (hasHook(doc, hook.event, hook.id, userHookDeferral(hook.relative, hook.args), userRecords)
            && hasHook(project, hook.event, hook.id, '', projectRecords)) {
            diagnostics.push({ severity: 'warning', code: 'duplicate-aiwg-hook', path: projectFile,
              message: `${provider} user and project settings both register AIWG ${hook.event} (${hook.id}), but a user hook does not defer to the project hook. Refresh the older global hook with aiwg refresh --provider ${provider} or aiwg use all --global --providers ${provider}.` });
          }
        }
      } catch { /* Existing config diagnostics own unreadable project settings. */ }
    }
    for (const [event, groups] of Object.entries(doc.hooks || {})) {
      if (!Array.isArray(groups)) continue;
      for (const group of groups) {
        for (const hook of Array.isArray(group?.hooks) ? group.hooks : []) {
          if (typeof hook?.command !== 'string' ||
            !/^node\s+["']?\.[\\/]?(?:claude|muse)[\\/]hooks[\\/]aiwg-[\w-]+\.(?:cjs|js)(?:["'\s]|$)/.test(hook.command)) continue;
          diagnostics.push({ severity: 'warning', code: 'relative-user-hook-command', path: file,
            message: `${provider} user ${event} hook depends on the session cwd. Run aiwg use all --global --providers ${provider} to anchor and verify it.` });
        }
      }
    }
  }
  return diagnostics;
}
