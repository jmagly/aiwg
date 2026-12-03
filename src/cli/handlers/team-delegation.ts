// Resolves native team instruction models and preserves tier intent on MC handoffs.
import { parseWorkerTier, resolveDelegation } from '../../models/delegation.js';
import type { HandlerContext } from './types.js';
import { startWorkerTelemetry, recordOrchestratorContext } from '../../activity-log/routing-telemetry.js';
import { randomUUID } from 'node:crypto';

export async function teamDelegation(ctx: HandlerContext, provider: string,
  members: Array<{ agent: string }>, assignment: string, tierValue?: string) {
  const requestedTier = parseWorkerTier(tierValue);
  if (provider !== 'claude') return { requestedTier, routes: [] };
  const routes = [];
  const sessionId = `team:${randomUUID()}`;
  for (const member of members) {
    const { record } = await resolveDelegation({ orchestrator: 'team',
      workerId: member.agent, assignment, provider, cwd: ctx.cwd, requestedTier });
    const telemetry = await startWorkerTelemetry(record, sessionId, ctx.cwd);
    routes.push({ ...record, telemetry });
  }
  await recordOrchestratorContext(sessionId, [], ctx.cwd);
  return { requestedTier, routes };
}
