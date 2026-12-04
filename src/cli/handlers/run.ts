/**
 * Run Command Handler
 *
 * Implements `aiwg run <script>` — executes user-defined scripts from
 * `.aiwg/aiwg.config` `scripts` section.
 *
 * Modelled on `npm run`. With no arguments, lists available scripts.
 *
 * Environment variables available in scripts:
 *   $AIWG_PROJECT   — absolute path to the project root
 *   $AIWG_PROVIDERS — comma-separated list of configured providers
 *
 * @implements #621
 */

import { spawn } from 'child_process';
import type { CommandHandler, HandlerContext, HandlerResult } from './types.js';
import { readAiwgConfig, getProjectDir } from '../../config/aiwg-config.js';
import { handlerResultFromError } from '../errors.js';
import * as ui from '../ui.js';
import { resolveOutputModes } from '../../output-modes/registry.js';

export function extractOutputModes(args: string[]): { args: string[]; modes: string[] } {
  const cleaned: string[] = [];
  const modes: string[] = [];
  let forwarding = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') {
      forwarding = true;
      cleaned.push(args[i]);
    } else if (!forwarding && args[i] === '--output-mode') {
      const id = args[i + 1];
      if (!id || id.startsWith('-')) throw new Error('--output-mode requires a mode ID');
      modes.push(id);
      i += 1;
    } else cleaned.push(args[i]);
  }
  return { args: cleaned, modes };
}

const cmdMetaChars = /([()\][%!^"`<>&|;, *?])/g;

/**
 * Quote one argument for a `cmd /d /s /c "..."` operand, as cross-spawn does
 * for a non-batch target: escape quotes and trailing backslashes for the
 * target's argv parser, wrap in quotes, then caret-escape cmd metacharacters.
 */
export function quoteCmdArgument(value: string): string {
  const argument = String(value)
    .replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
    .replace(/(?=(\\+?)?)\1$/, '$1$1');
  return `"${argument}"`.replace(cmdMetaChars, '^$1');
}

/**
 * Build the shell invocation for a configured script. Extra arguments are
 * appended like `npm run`: on POSIX they travel as positional parameters
 * (`"$@"`), so they are never parsed as shell code.
 */
export function buildScriptInvocation(
  command: string,
  args: readonly string[] = [],
  platform: NodeJS.Platform = process.platform,
): { file: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform === 'win32') {
    if (args.length === 0) return { file: 'cmd', args: ['/c', command] };
    return { file: 'cmd', args: ['/d', '/s', '/c', `"${[command, ...args.map(quoteCmdArgument)].join(' ')}"`],
      windowsVerbatimArguments: true };
  }
  if (args.length === 0) return { file: 'sh', args: ['-c', command] };
  return { file: 'sh', args: ['-c', `${command} "$@"`, 'aiwg-run', ...args] };
}

/**
 * Execute a shell command with inherited stdio.
 * Returns the exit code.
 */
function runScript(
  command: string,
  env: Record<string, string>,
  cwd: string,
  args: readonly string[] = [],
): Promise<number> {
  return new Promise((resolve, reject) => {
    const invocation = buildScriptInvocation(command, args);
    const child = spawn(invocation.file, invocation.args, {
      stdio: 'inherit',
      env: { ...process.env, ...env },
      cwd,
      ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });

    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

export const runHandler: CommandHandler = {
  id: 'run',
  name: 'Run Script',
  description: 'Run a user-defined script from aiwg.config',
  category: 'utility',
  aliases: [],

  async help(): Promise<HandlerResult> {
    printRunUsage();
    return { exitCode: 0 };
  },

  async execute(ctx: HandlerContext): Promise<HandlerResult> {
    let parsed: { args: string[]; modes: string[] };
    try { parsed = extractOutputModes(ctx.args); } catch (error) { return { exitCode: 1, message: (error as Error).message }; }
    const scriptName = parsed.args[0];
    const projectDir = getProjectDir(ctx, ctx.args);
    let outputModeEnv: Record<string, string> = {
      AIWG_OUTPUT_MODES: '',
      AIWG_OUTPUT_MODES_JSON: '[]',
    };
    try {
      const resolved = await resolveOutputModes(projectDir, ctx.frameworkRoot, parsed.modes);
      if (resolved.modes.length > 0) {
        outputModeEnv = {
          AIWG_OUTPUT_MODES: resolved.modes.map(mode => mode.id).join(','),
          AIWG_OUTPUT_MODES_JSON: JSON.stringify(resolved.modes),
        };
      }
    } catch (error) {
      return { exitCode: 1, message: `Output mode resolution failed: ${(error as Error).message}` };
    }

    // #1231 — intercept --help/-h before script lookup so the user sees
    // help for both run forms, not "No script named '--help'".
    if (scriptName === '--help' || scriptName === '-h') {
      printRunUsage();
      return { exitCode: 0 };
    }

    // #1227 — `aiwg run skill <name>` dispatches to the script-bearing
    // skill executor in src/skills/run.ts. Routed here so we don't have
    // two handlers competing for `id: "run"` in the dispatch table.
    if (scriptName === 'skill') {
      try {
        const { main } = await import('../../skills/run.js');
        const exitCode = await main(parsed.args, outputModeEnv);
        return { exitCode };
      } catch (error) {
        const result = handlerResultFromError(error);
        return { ...result, message: `Skill run failed: ${result.message}` };
      }
    }

    const config = await readAiwgConfig(projectDir);

    if (!config) {
      return {
        exitCode: 1,
        message: [
          "Error: No .aiwg/aiwg.config found in this project.",
          '',
          "Run 'aiwg init' to create one, then ask your AIWG agent to establish project policy.",
        ].join('\n'),
      };
    }

    const scripts = config.scripts ?? {};

    // No script name — list available scripts AND mention `run skill <name>`
    // (#1231) so users discover the sibling form.
    if (!scriptName) {
      ui.blank();
      console.log(`  ${ui.brandMark()} ${ui.bold('Available Scripts')}`);
      ui.rule();

      const entries = Object.entries(scripts);
      if (entries.length === 0) {
        ui.dim('  No scripts defined in .aiwg/aiwg.config');
        ui.blank();
        ui.dim('  Add scripts to the "scripts" section, e.g.:');
        ui.dim('    "deploy": "aiwg use all"');
        ui.blank();
      } else {
        const nameWidth = Math.max(...entries.map(([n]) => n.length), 6);
        for (const [name, cmd] of entries) {
          console.log(`  ${name.padEnd(nameWidth)}  ${ui.dimText(cmd)}`);
        }
        ui.blank();
        ui.dim(`  Run with: aiwg run <script-name>`);
        ui.blank();
      }
      ui.dim(`  Or run a script-bearing skill: aiwg run skill <name>`);
      ui.dim(`  See \`aiwg run --help\` for both forms.`);
      ui.blank();
      return { exitCode: 0 };
    }

    // Look up the script
    const command = scripts[scriptName];
    if (!command) {
      const available = Object.keys(scripts);
      const hint = available.length > 0
        ? `\nAvailable: ${available.join(', ')}`
        : '\nNo scripts defined. Run `aiwg init`, then ask your AIWG agent to finish project setup.';
      return {
        exitCode: 1,
        message: `Error: No script named '${scriptName}'${hint}`,
      };
    }

    // Build environment
    const env: Record<string, string> = {
      AIWG_PROJECT: projectDir,
      AIWG_PROVIDERS: config.providers.join(','),
      ...outputModeEnv,
    };

    ui.blank();
    console.log(`  ${ui.brandMark()} ${ui.bold(`aiwg run ${scriptName}`)}`);
    ui.dim(`  > ${command}`);
    console.log('');

    let exitCode: number;
    try {
      // Arguments after the script name are forwarded; a leading `--` only
      // separates them from `aiwg run` options.
      const forwarded = parsed.args.slice(1);
      if (forwarded[0] === '--') forwarded.shift();
      exitCode = await runScript(command, env, projectDir, forwarded);
    } catch (error) {
      const result = handlerResultFromError(error);
      return { ...result, message: `Error executing script: ${result.message}` };
    }

    if (exitCode !== 0) {
      console.log('');
      ui.warn(`Script '${scriptName}' exited with code ${exitCode}`);
    }

    return { exitCode };
  },
};

function printRunUsage(): void {
  console.log('Usage: aiwg run <script-name> [--output-mode <id>] [args...]');
  console.log('       aiwg run skill <skill-name> [--output-mode <id>] [--cwd <path>] [-- <args forwarded to script>]');
  console.log('');
  console.log('Two forms share the `run` namespace:');
  console.log('');
  console.log('  aiwg run <script-name>');
  console.log('    Execute a user-defined script from .aiwg/aiwg.config (modeled on `npm run`).');
  console.log('    With no arguments, lists available scripts.');
  console.log('');
  console.log('  aiwg run skill <skill-name>');
  console.log('    Execute a script-bearing skill via the artifact index. Skills with a');
  console.log('    `script:` frontmatter declaration are dispatched through the runtime');
  console.log('    registry (node/python3/bash/sh/pwsh/ruby/auto). Find skills with');
  console.log('    `aiwg discover "<phrase>"` — executable skills are flagged `executable: true`.');
  console.log('');
  console.log('Examples:');
  console.log('  aiwg run                                # list available user scripts');
  console.log('  aiwg run deploy                         # run user script "deploy"');
  console.log('  aiwg run skill voice-apply -- --voice technical-authority --input draft.md');
  console.log('  aiwg run skill template-engine -- render adr-template.md --vars vars.yaml');
  console.log('  aiwg run skill <name> --cwd <path>      # explicit CWD override');
}
