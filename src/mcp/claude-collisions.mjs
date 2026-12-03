import { readFile } from 'node:fs/promises';
import { claudeDesktopConfigPath } from './claude-install.mjs';

/** Desktop chat definitions take precedence in local Code-tab sessions. Never echo definitions. */
export async function claudeDesktopCollisions(provider, scope, names, configPath) {
  if (!['claude', 'claude-code'].includes(provider) || scope === 'user' || names.length === 0) return [];
  const desktopPath = claudeDesktopConfigPath();
  let config;
  try {
    config = JSON.parse(await readFile(desktopPath, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)
      || (config.mcpServers !== undefined && (!config.mcpServers
        || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)))) throw new Error('Invalid server map');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    return [`Cannot check Claude Desktop shadowing at ${desktopPath}; check its server map before using ${configPath} in the Code tab.`];
  }
  return names.filter(name => Object.hasOwn(config.mcpServers ?? {}, name)).map(name =>
    `Claude Desktop server ${JSON.stringify(name)} in ${desktopPath} shadows ${configPath} in local Code-tab sessions. Remove or rename the Desktop entry, or use a distinct project server name; restart Desktop after changing its config.`);
}
