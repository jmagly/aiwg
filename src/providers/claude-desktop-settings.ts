// Read-only effective-settings inspection. Never return settings values or parse errors.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { claudeConfigDir, object } from './claude-desktop.js';

export function claudeManagedSettingsFile(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  return path.join(platform === 'darwin' ? '/Library/Application Support/ClaudeCode'
    : platform === 'win32' ? path.join(env.ProgramFiles || 'C:\\Program Files', 'ClaudeCode')
      : '/etc/claude-code', 'managed-settings.json');
}

const GUIDANCE: Record<string, string> = {
  disableDesktopLocalSessions: 'Local Desktop sessions are disabled by policy. Ask the administrator to permit local sessions; local task/preview setup cannot bypass this policy.',
  browserExternalPageTools: 'External-page browser tools are controlled by policy. Ask the administrator about allowed browser tools.',
  disableBrowserExternalNavigation: 'External browser navigation is disabled by policy. Ask the administrator to permit navigation.',
  managedMcpServers: 'MCP servers are controlled by policy. Ask the administrator to change the managed server list; local MCP edits cannot override it.',
};

export async function inspectClaudeDesktopSettings(projectRoot: string, env: NodeJS.ProcessEnv = process.env,
  managedFile = claudeManagedSettingsFile(env)) {
  const effective = new Map<string, { value: unknown; source: string }>();
  const diagnostics: string[] = [];
  const sources = [
    ['user', path.join(claudeConfigDir(env), 'settings.json')],
    ['project', path.join(projectRoot, '.claude/settings.json')],
    ['local', path.join(projectRoot, '.claude/settings.local.json')],
    ['managed', managedFile],
  ];
  for (const [source, file] of sources) {
    try {
      const settings: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (!object(settings)) throw new Error('shape');
      for (const key of Object.keys(GUIDANCE)) {
        if (Object.hasOwn(settings, key)) effective.set(key, { value: settings[key], source });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') diagnostics.push(`Could not inspect ${source} Claude settings; repair the settings JSON. Values are omitted.`);
    }
  }
  const controls = [...effective].filter(([key, { value }]) => key === 'managedMcpServers' || key === 'browserExternalPageTools'
    ? value !== undefined && value !== null : value === true)
    .map(([key, { source }]) => ({ key, source, message: `${key} (${source} settings): ${GUIDANCE[key]}` }));
  return { controls, diagnostics };
}
