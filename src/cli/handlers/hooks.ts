import { pathToFileURL } from 'node:url';
// Explicit standalone installation surface; deployment commands already carry admin.deploy.
import fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { installAiwgHooks } from '../../extensions/claude-hooks-installer.js';
import { parseAdminPlanOptions, administrativeTierConfigured } from '../../policy/admin-plan.js';
import { GitHookInstaller } from '../git-hooks.js';
import { registerHooks } from '../cli-extension-loader.js';
import { bridgeAll, loadHookSources } from '../../smiths/hook-bridge/index.js';
import { installCodexPromptDiscovery } from '../../smiths/hook-bridge/codex-translator.js';
import { installCursorPromptDiscovery } from '../../smiths/hook-bridge/cursor-translator.js';
import { installFactoryPromptDiscovery } from '../../smiths/hook-bridge/factory-translator.js';
import { installAntigravityPromptDiscovery } from '../../smiths/hook-bridge/antigravity-translator.js';
import type { CommandHandler, HandlerContext } from './types.js';

const help = `Usage: aiwg hooks install --provider NAME [--target DIR] [--scope project|user]
  --hook pre-commit|pre-push   Install a Git validation hook instead
  --manifest FILE --namespace NAME   Register manifest-declared Claude hooks
  --bridge --providers A,B    Install canonical cross-provider hooks as one plan
  --dry-run                  Print the administrative action and digest
  --grant ID | --authorize DIGEST    Use an existing native-confirmed grant
  --force | --append         Git hook replacement/append mode
  --help                     Show this help
`;

export const hooksHandler: CommandHandler = {
  id: 'hooks', name: 'Hooks', description: 'Install reviewed provider or Git hooks', category: 'maintenance', aliases: [],
  async help() { return { exitCode: 0, message: help, rawOutput: true }; },
  async execute(ctx: HandlerContext) {
    try {
      const { args, options: authority } = parseAdminPlanOptions(ctx.args);
      if (args[0] !== 'install') throw new Error('Expected hooks install; see aiwg hooks --help');
      const values = new Map<string, string>(); const flags = new Set<string>();
      for (let i = 1; i < args.length; i++) {
        const flag = args[i];
        if (['--provider', '--providers', '--target', '--scope', '--hook', '--manifest', '--namespace'].includes(flag)) {
          const value = args[++i];
          if (!value || value.startsWith('-') || values.has(flag)) throw new Error(`${flag} requires one value`);
          values.set(flag, value);
        } else if (['--dry-run', '--force', '--append', '--bridge'].includes(flag)) flags.add(flag);
        else throw new Error(`Unknown hooks option: ${flag}`);
      }
      const scope = values.get('--scope') ?? 'project';
      if (!['project', 'user'].includes(scope)) throw new Error('--scope must be project or user');
      const projectPath = scope === 'user' ? homedir() : path.resolve(values.get('--target') ?? ctx.cwd);
      const authorizationProject = await administrativeTierConfigured(ctx.cwd) ? ctx.cwd : projectPath;
      const options = { ...authority, authorizationProject, projectPath, frameworkRoot: ctx.frameworkRoot,
        dryRun: flags.has('--dry-run'), force: flags.has('--force'), scope: scope as 'project' | 'user' };
      const hook = values.get('--hook');
      if (hook) {
        if (!['pre-commit', 'pre-push'].includes(hook)) throw new Error('--hook must be pre-commit or pre-push');
        if (scope !== 'project' || authorizationProject !== projectPath) throw new Error('Git hooks require the governing project as --target');
        const installer = new GitHookInstaller(projectPath);
        await (hook === 'pre-commit' ? installer.installPreCommitHook({ ...options, append: flags.has('--append') })
          : installer.installPrePushHook({ ...options, append: flags.has('--append') }));
      } else if (values.has('--manifest')) {
        const namespace = values.get('--namespace'); if (!namespace) throw new Error('--manifest requires --namespace NAME');
        const manifest = JSON.parse(await fs.readFile(path.resolve(values.get('--manifest')!), 'utf8'));
        await registerHooks(projectPath, namespace, manifest.subcommands ?? manifest, options);
      } else if (flags.has('--bridge')) {
        const providers = values.get('--providers')?.split(',').filter(Boolean);
        if (!providers?.length) throw new Error('--bridge requires --providers A,B');
        const loaded = await loadHookSources(ctx.frameworkRoot); if (loaded.errors.length) throw new Error(loaded.errors.join('\n'));
        const results = await bridgeAll(loaded.sources, providers, options);
        if (results.some(result => result.skipped)) throw new Error(results.flatMap(result => result.warnings).join('\n') || 'Hook bridge skipped installation');
      } else {
        const provider = values.get('--provider'); if (!provider) throw new Error('--provider requires one value');
        if (provider === 'claude') await installAiwgHooks(options);
        else if (provider === 'muse') {
          const module = await import(pathToFileURL(path.join(ctx.frameworkRoot, 'tools/agents/providers/muse-hooks.mjs')).href);
          module.deployMuseHooks(projectPath, { ...options, quiet: true });
        }
        else {
          const installers = { codex: installCodexPromptDiscovery, cursor: installCursorPromptDiscovery,
            factory: installFactoryPromptDiscovery, antigravity: installAntigravityPromptDiscovery };
          const install = installers[provider as keyof typeof installers];
          if (!install) throw new Error('Use --bridge --providers NAME for this provider');
          const result = await install(options); if (result.skipped) throw new Error(result.skipReason);
        }
      }
      return { exitCode: 0 };
    } catch (error) { return { exitCode: 1, message: error instanceof Error ? error.message : String(error) }; }
  },
};
