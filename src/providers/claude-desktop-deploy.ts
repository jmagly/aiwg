// Extend Claude post-deployment with guarded, entry-owned Desktop output.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assertConfigDestination, writeConfigAtomic } from '../mcp/config-file.mjs';
import { claudeConfigDir, desktopApplicable, desktopTasks, LAUNCH_ID, managed, managedTask,
  object, scheduledTaskManualStep } from './claude-desktop.js';

async function readOptional(file: string): Promise<string | null> {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

/** Inspect existing scripts only; never execute a project command during deployment. */
async function previewConfiguration(root: string): Promise<Record<string, unknown> | null> {
  try {
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    const script = ['dev', 'preview', 'start'].find(name => typeof pkg.scripts?.[name] === 'string' && pkg.scripts[name].trim());
    if (!script) return null;
    const portMatch = /(?:--port(?:=|\s+)|PORT=)(\d{2,5})\b/.exec(pkg.scripts[script]);
    const port = portMatch ? Number(portMatch[1]) : 3000;
    return { name: 'AIWG project preview', runtimeExecutable: 'npm', runtimeArgs: ['run', script],
      port: port > 0 && port < 65536 ? port : 3000, cwd: root, autoPort: true,
      _aiwg_managed: true, _aiwg_id: LAUNCH_ID };
  } catch { return null; }
}

export async function deployClaudeDesktop(projectRoot: string, opts: { dryRun?: boolean; scope?: string; userScope?: boolean } = {},
  env: NodeJS.ProcessEnv = process.env) {
  const result = { support: 'degraded' as const, writtenFiles: [] as string[], diagnostics: [] as string[],
    manualStep: scheduledTaskManualStep(projectRoot) };
  if (!desktopApplicable(env) || opts.scope === 'user' || opts.userScope) return null;
  if (opts.dryRun) return result;
  const root = path.resolve(projectRoot);
  const launch = path.join(root, '.claude/launch.json');
  try {
    await assertConfigDestination(launch, root);
    const raw = await readOptional(launch);
    const doc: unknown = raw === null ? { version: '0.0.1', autoVerify: false, configurations: [],
      _aiwg_managed: true, _aiwg_id: LAUNCH_ID } : JSON.parse(raw);
    if (!object(doc) || !Array.isArray(doc.configurations)
      || raw !== null && !managed(doc, LAUNCH_ID) && !doc.configurations.some(entry => managed(entry, LAUNCH_ID))) {
      result.diagnostics.push('launch.json left untouched: invalid shape or unmanaged file.');
    } else {
      const configuration = await previewConfiguration(root);
      if (configuration) {
        const collision = doc.configurations.some(entry => object(entry) && !managed(entry, LAUNCH_ID)
          && (entry.name === configuration.name || entry._aiwg_id === LAUNCH_ID));
        if (collision) result.diagnostics.push('launch.json: preserved operator preview entry with conflicting name/id.');
        else {
          const index = doc.configurations.findIndex(entry => managed(entry, LAUNCH_ID));
          if (index === -1) doc.configurations.push(configuration);
          else doc.configurations[index] = configuration;
        }
      } else result.diagnostics.push('launch.json: no package.json dev, preview or start script; add a preview configuration in Desktop UI.');
      const content = `${JSON.stringify(doc, null, 2)}\n`;
      if (raw !== content) {
        await writeConfigAtomic(launch, content, { projectRoot: root });
        result.writtenFiles.push(launch);
      }
    }
  } catch {
    result.diagnostics.push('launch.json left untouched: unreadable, unparsable or unsafe destination.');
  }
  for (const task of desktopTasks(root, env)) {
    try {
      const configRoot = claudeConfigDir(env);
      // Include the config directory itself in symlink checks, even with an override.
      await assertConfigDestination(task.file, path.dirname(configRoot));
      const raw = await readOptional(task.file);
      if (raw !== null && !managedTask(raw, task.id)) {
        result.diagnostics.push(`${task.name} left untouched: unparsable or unmanaged scheduled task.`);
        continue;
      }
      if (raw !== task.content) {
        await writeConfigAtomic(task.file, task.content, { projectRoot: path.dirname(configRoot), userScope: true });
        result.writtenFiles.push(task.file);
      }
    } catch {
      result.diagnostics.push(`${task.name} left untouched: unreadable or unsafe scheduled-task destination.`);
    }
  }
  return result;
}
