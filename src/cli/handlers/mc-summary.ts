// Read an existing conductor ledger without session synchronization or persistence.
import { validateStepField } from '../../flow/step-validation.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { summarizeMissionLedger } from '../../serve/mission-conductor.js';
import type { MissionLedger } from '../../serve/mission-conductor.js';
import type { HandlerContext, HandlerResult } from './types.js';
import { parseFlag, hasFlag } from './mc-args.js';
import * as ui from '../ui.js';

function ledgerShape(value: any): value is MissionLedger {
  if (value?.flowRouting !== undefined) validateStepField('stepRoutingReportV1', value.flowRouting);
  return value !== null && typeof value === 'object' && typeof value.missionId === 'string'
    && Array.isArray(value.cycles) && value.cycles.every((cycle: any) => cycle
      && typeof cycle.cycleId === 'string' && typeof cycle.routed === 'boolean')
    && (value.flowRouting !== undefined || new Set(value.cycles.map((cycle: any) => cycle.cycleId)).size === value.cycles.length)
    && value.checkpoint && ['completed', 'failed', 'pending'].every(key =>
      Array.isArray(value.checkpoint[key]) && value.checkpoint[key].every((id: unknown) => typeof id === 'string'))
    // A future execution mode is classified unknown by the summary, not rejected.
    && (value.executionMode === undefined || typeof value.executionMode === 'string');
}

export async function mcSummary(ctx: HandlerContext): Promise<HandlerResult> {
  const path = parseFlag(ctx.args, '--ledger');
  if (!path || path.startsWith('--')) {
    ui.error('Usage: aiwg mc summary --ledger <path> [--json]');
    return { exitCode: 1 };
  }
  try {
    const ledger: unknown = JSON.parse(await readFile(resolve(ctx.cwd, path), 'utf8'));
    if (!ledgerShape(ledger)) throw new Error('Invalid Mission ledger: cycles and checkpoints are required');
    const summary = summarizeMissionLedger(ledger);
    if (hasFlag(ctx.args, '--json')) console.log(JSON.stringify(summary, null, 2));
    else {
      console.log(`Mission ${summary.missionId}`);
      console.log(Object.entries(summary.counts).map(([status, count]) => `${status}: ${count}`).join(', '));
      if (summary.flowCompletion) {
        const { terminalOutcome, requiredStepCoverage, strictCompletion } = summary.flowCompletion;
        console.log(`Terminal outcome: ${terminalOutcome}`);
        console.log(`Required-step coverage: ${requiredStepCoverage.visited}/${requiredStepCoverage.total}`);
        console.log(`Strict completion: ${strictCompletion}`);
      }
      for (const cycle of summary.cycles) console.log(`${cycle.cycleId}: ${cycle.status} — ${cycle.reason}`);
    }
    return { exitCode: 0 };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ui.error(message);
    return { exitCode: 1, message };
  }
}
