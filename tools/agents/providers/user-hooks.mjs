// Finalize user hook registrations after promotion, using the real provider home.
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importImpl } from '../../_resolve-impl.mjs';
import { deployMuseHooks } from './muse-hooks.mjs';

export async function installUserHooks(provider, cfg) {
  const { runStandaloneHookBatch } = await importImpl(import.meta.url, 'cli/standalone-hook-authorization.js');
  const project = cfg.authorizationProject ?? process.cwd();
  const home = os.homedir();
  const options = { ...cfg, projectPath: project, scope: 'user' };
  const selection = { hooks: cfg.hooks !== false, attribution: cfg.attribution !== false,
    commandsOnly: !!cfg.commandsOnly, rulesOnly: !!cfg.rulesOnly, skillsOnly: !!cfg.skillsOnly,
    kernelOnly: cfg.kernelOnly === true };
  return runStandaloneHookBatch(project, 'provider-user-hooks', { provider, scope: 'user', home, selection }, options, async () => {
    const result = await installHooks(provider, { ...cfg, dryRun: true });
    const directory = provider === 'codex' ? process.env.CODEX_HOME || path.join(home, '.codex') : path.join(home, `.${provider}`);
    const files = [path.join(directory, provider === 'claude' ? 'settings.json' : 'hooks.json'),
      path.join(directory, '.aiwg-manifest.json')];
    if (provider === 'muse') files.push(path.join(directory, '.aiwg-hooks.json'));
    for (const name of ['aiwg-prompt-discovery.cjs', ...(provider === 'claude' ? ['aiwg-session.cjs', 'aiwg-trace.cjs'] : [])]) {
      files.push(path.join(directory, 'hooks', name));
    }
    files.push(...(result?.retiredScripts || []));
    return { result, files };
  }, () => installHooks(provider, cfg));
}

async function installHooks(provider, cfg) {
  const frameworkRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const enabled = cfg.hooks !== false && !cfg.commandsOnly && !cfg.rulesOnly && (!cfg.skillsOnly || cfg.kernelOnly === true);
  const home = os.homedir();
  if (provider === 'claude' && (enabled || cfg.attribution !== false)) {
    const { installAiwgHooks } = await importImpl(import.meta.url, 'extensions/claude-hooks-installer.js');
    const result = await installAiwgHooks({ projectPath: home, frameworkRoot, scope: 'user', hooks: enabled,
      attribution: cfg.attribution !== false, dryRun: cfg.dryRun });
    // Same surface as project post-deploy: operator-facing settings warnings are never swallowed.
    for (const warning of result?.warnings || []) console.warn(`Claude settings: ${warning}`);
    return result;
  }
  if (provider === 'codex' && enabled) {
    const { installCodexPromptDiscovery } = await importImpl(import.meta.url, 'smiths/hook-bridge/codex-translator.js');
    return installCodexPromptDiscovery({ projectPath: home, frameworkRoot, scope: 'user',
      hookDirectory: process.env.CODEX_HOME || path.join(home, '.codex'), dryRun: cfg.dryRun });
  }
  if (provider === 'muse' && enabled) return deployMuseHooks(home, { quiet: cfg.quiet, scope: 'user', dryRun: cfg.dryRun });
}
