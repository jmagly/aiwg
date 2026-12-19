/**
 * Activity-log auto-append hook
 *
 * Post-command hook that automatically appends an activity-log entry
 * after qualifying CLI commands succeed. Closes the discipline gap
 * called out in the activity-log rule:
 *
 *   "Subagents silently create and delete artifacts with no record
 *   visible to the parent orchestrator"
 *
 * Failures are non-blocking: if the entry can't be written, we log to
 * stderr and let the primary command's success stand.
 *
 * @design @docs/storage/overview.md
 * @issue #934
 * @issue #978
 */

import type { ActivityOperation } from '../../../activity-log/types.js';
import { formatEntry } from '../../../activity-log/types.js';
import { resolveStorage } from '../../../storage/index.js';
import type { HookContext, HookHandler, HookResult } from '../types.js';

const LOG_PATH = 'activity.log';

/** Classify the router in src/artifacts/cli.ts, including its mixed nested commands. */
function indexOperation(args: string[]): ActivityOperation | undefined {
  const [subcommand, ...rest] = args;
  switch (subcommand) {
    case 'build':
    case 'refresh':
    case 'sync':
    case 'migrate-legacy':
    case 'embed':
      return 'update';
    case 'watch':
      return rest.includes('--status') ? undefined : 'update';
    case 'export':
    case 'eval-discovery':
      return rest.includes('--out') ? 'update' : undefined;
    case 'views':
      // views build only prints dispatch plans; add/remove persist changes.
      return rest[0] === 'add' || rest[0] === 'remove' ? 'update' : undefined;
    case 'enrich':
      // Match enrichment/cli.ts precedence: reset, list, apply, plan.
      if (rest.includes('--reset')) return 'update';
      if (rest.includes('--list')) return undefined;
      return rest.includes('--apply') ? 'update' : undefined;
    default:
      return undefined;
  }
}

/** Classify src/ops/cli.ts after stripping its global --config-dir option. */
function opsOperation(args: string[]): ActivityOperation | undefined {
  const filtered: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config-dir' && i + 1 < args.length) i++;
    else filtered.push(args[i]);
  }
  const [subcommand, ...rest] = filtered;
  switch (subcommand) {
    case 'init':
    case 'use':
    case 'push':
    case 'adopt':
      return 'create';
    case 'discover':
      return rest.some(arg => ['--register', '--yes', '-y'].includes(arg)) ? 'create' : undefined;
    case 'evidence':
      return rest[0] === 'prepare' ? 'create' : undefined;
    default:
      return undefined;
  }
}

/**
 * Map of CLI command id → operation token. Commands not in this map
 * skip the hook (most reads, queries, scaffolding helpers, etc.).
 * Mixed command families resolve their operation from the supported subcommand.
 */
const COMMAND_OPERATION_MAP: Record<string, ActivityOperation | ((args: string[]) => ActivityOperation | undefined)> = {
  // Framework deployment
  use: 'deploy',
  refresh: 'deploy',
  remove: 'delete',

  // Extension scaffolding
  'add-agent': 'create',
  'add-command': 'create',
  'add-skill': 'create',
  'add-template': 'create',
  'add-behavior': 'create',

  // Validation
  'validate-metadata': 'lint',

  // Index updates
  index: indexOperation,

  // Ops ecosystem
  ops: opsOperation,
  models: 'delete', // Only the exact quota-clear subcommand below mutates quota state.
};

/**
 * Build a one-line summary from the command + args. Bounded to ≤120
 * chars per the activity-log rule.
 */
function summarize(command: string, args: string[]): string {
  const argString = args.join(' ').trim();
  const base = argString.length > 0 ? `aiwg ${command} ${argString}` : `aiwg ${command}`;
  if (base.length <= 120) return base;
  return base.slice(0, 117) + '...';
}

/**
 * Returns true when AIWG_SKIP_ACTIVITY_LOG is set to a truthy value.
 * Mirrors the gate in src/activity-log/cli.ts (#975).
 */
function isActivityLogSkipped(): boolean {
  const raw = process.env['AIWG_SKIP_ACTIVITY_LOG'];
  if (!raw) return false;
  const v = raw.toLowerCase().trim();
  if (v === '0' || v === 'false' || v === '') return false;
  return true;
}

export const activityLogPostCommandHook: HookHandler = {
  id: 'aiwg:activity-log-auto-append',
  event: 'post-command',
  priority: 100,
  filter: {
    // Only fire for the commands we know how to summarize. The map above
    // is the source of truth.
    commands: Object.keys(COMMAND_OPERATION_MAP),
  },

  async execute(ctx: HookContext): Promise<HookResult> {
    if (ctx.command === 'models' && (ctx.args[0] !== 'quota' || ctx.args[1] !== 'clear')) {
      return { action: 'continue' };
    }
    // Dry runs and help only preview the command. The post-command hook must
    // not create activity.log as a side effect of that preview.
    if (ctx.args.some(arg => ['--dry-run', '--help', '-h'].includes(arg))) {
      return { action: 'continue' };
    }

    // Skip on env-var opt-out
    if (isActivityLogSkipped()) {
      return { action: 'continue' };
    }

    // Skip if the command failed (post-command runs even on failure for
    // some hook flows; we never want to log a failure as a successful op)
    const exitCode = ctx.data?.['exitCode'];
    if (typeof exitCode === 'number' && exitCode !== 0) {
      return { action: 'continue' };
    }

    const mapped = COMMAND_OPERATION_MAP[ctx.command];
    const operation = typeof mapped === 'function' ? mapped(ctx.args) : mapped;
    if (!operation) {
      // Filter should prevent this, but defensive
      return { action: 'continue' };
    }

    try {
      const adapter = await resolveStorage('activity_log');
      const line =
        formatEntry({
          timestamp: new Date(),
          operation,
          summary: summarize(ctx.command, ctx.args),
        }) + '\n';

      // Prefer atomic append (#976) when available
      if (typeof adapter.append === 'function') {
        const existing = (await adapter.read(LOG_PATH)) ?? '';
        if (existing.length > 0 && !existing.endsWith('\n')) {
          await adapter.append(LOG_PATH, '\n');
        }
        await adapter.append(LOG_PATH, line);
      } else {
        const existing = (await adapter.read(LOG_PATH)) ?? '';
        const trailing = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
        await adapter.write(LOG_PATH, existing + trailing + line);
      }
    } catch (err) {
      // Non-blocking — log to stderr and let the primary command's
      // success stand. Per the activity-log rule's "Rule 4: Non-Blocking".
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`activity-log auto-append failed (non-fatal): ${msg}\n`);
    }

    return { action: 'continue' };
  },
};

/**
 * The list of commands the hook fires for. Exported for tests.
 */
export const HOOKED_COMMANDS = Object.keys(COMMAND_OPERATION_MAP);
