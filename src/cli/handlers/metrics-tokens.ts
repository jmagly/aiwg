import path from 'node:path';
import { readRoutingActivity, routingReport, formatRoutingReport } from '../../cost/routing-report.js';
import type { CommandHandler, HandlerContext, HandlerResult } from './types.js';

export async function localTelemetryReport(ctx: HandlerContext, context: boolean): Promise<HandlerResult> {
  const args = ctx.args;
  const values: Record<string, string> = {};
  const switches = new Set(['--json', context ? '--orchestrator-context' : '--by-tier']);
  for (let i = 0; i < args.length; i++) {
    if (switches.has(args[i])) continue;
    if (!['--activity-log', '--session'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('-')) {
      return { exitCode: 2, message: `Invalid or missing telemetry option: ${args[i]}` };
    }
    values[args[i]] = args[++i];
  }
  try {
    const content = await readRoutingActivity(ctx.cwd,
      values['--activity-log'] ? path.resolve(ctx.cwd, values['--activity-log']) : undefined);
    const report = routingReport(content, values['--session']);
    return { exitCode: 0, rawOutput: true, message: args.includes('--json')
      ? JSON.stringify(context ? { version: report.version, sessions: report.sessions, unknown: report.unknown } : report, null, 2)
      : formatRoutingReport(report, context) };
  } catch { return { exitCode: 1, message: 'Unable to read activity log for telemetry report.' }; }
}

export const metricsTokensHandler: CommandHandler = {
  id: 'metrics-tokens', name: 'Token Metrics', category: 'utility', aliases: [],
  description: 'Report observed orchestrator peak context by session',
  async help() { return { exitCode: 0, message: 'Usage: aiwg metrics-tokens --orchestrator-context [--session <id>] [--activity-log <file>] [--json]' }; },
  async execute(ctx) {
    const usage = 'Usage: aiwg metrics-tokens --orchestrator-context [--session <id>] [--activity-log <file>] [--json]';
    if (ctx.args.includes('--help') || ctx.args.includes('-h')) return { exitCode: 0, message: usage };
    if (!ctx.args.includes('--orchestrator-context')) return { exitCode: 2, message: usage };
    return localTelemetryReport(ctx, true);
  },
};
