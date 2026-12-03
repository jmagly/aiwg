// Offline projections of activity-log observations; never price estimates.
import { readFile } from 'node:fs/promises';
import { resolveStorage } from '../storage/index.js';
import { parseTelemetry, type RoutingTelemetry } from '../activity-log/routing-telemetry.js';

export async function readRoutingActivity(cwd: string, filename?: string): Promise<string> {
  if (filename) return readFile(filename, 'utf8');
  return (await (await resolveStorage('activity_log', cwd)).read('activity.log')) ?? '';
}

export function routingReport(content: string, sessionId?: string) {
  const records = parseTelemetry(content).filter(r => !sessionId || r.session_id === sessionId);
  const workers = new Map<string, RoutingTelemetry>();
  const sessions = new Map<string, number | null>();
  for (const r of records) {
    if (r.session_id && !sessions.has(r.session_id)) sessions.set(r.session_id, null);
    if (r.kind === 'worker-routing') workers.set(r.id, r);
    else if (r.peak_context_tokens !== null) sessions.set(r.session_id,
      Math.max(sessions.get(r.session_id) ?? r.peak_context_tokens, r.peak_context_tokens));
  }
  const groups = new Map<string, RoutingTelemetry[]>();
  for (const worker of workers.values()) {
    const key = JSON.stringify([worker.requested_tier, worker.resolved_tier, worker.resolved_model]);
    groups.set(key, [...(groups.get(key) ?? []), worker]);
  }
  const totals = (rows: RoutingTelemetry[], field: 'input_tokens' | 'output_tokens' | 'cost_usd' | 'returned_summary_bytes') => {
    const known = rows.map(r => r[field]).filter((n): n is number => n !== null);
    return { total: known.length === rows.length ? known.reduce((sum, n) => sum + n, 0) : null,
      reported_subtotal: known.length ? known.reduce((sum, n) => sum + n, 0) : null, unknown_workers: rows.length - known.length };
  };
  return { version: 1, source: 'activity-log', unknown: 'null',
    workers: [...workers.values()],
    tiers: [...groups.values()].map(rows => ({ requested_tier: rows[0].requested_tier,
      resolved_tier: rows[0].resolved_tier, resolved_model: rows[0].resolved_model, workers: rows.length,
      input_tokens: totals(rows, 'input_tokens'), output_tokens: totals(rows, 'output_tokens'),
      returned_summary_bytes: totals(rows, 'returned_summary_bytes'), cost_usd: totals(rows, 'cost_usd'),
      result_used: { yes: rows.filter(r => r.result_used === true).length,
        no: rows.filter(r => r.result_used === false).length, unknown: rows.filter(r => r.result_used === null).length } })),
    sessions: [...sessions].map(([session_id, peak_context_tokens]) => ({ session_id, peak_context_tokens })),
  };
}

export function formatRoutingReport(report: ReturnType<typeof routingReport>, context = false) {
  const show = (value: unknown) => value === null ? 'unknown' : String(value);
  if (context) return ['Orchestrator peak context tokens (observed high-water mark)',
    ...report.sessions.map(r => `${r.session_id}: ${show(r.peak_context_tokens)}`),
    ...(report.sessions.length ? [] : ['No session observations; context unknown.'])].join('\n');
  return ['Routing cost by requested/resolved tier (USD; unknown values are null in JSON)',
    ...report.tiers.map(r => `${show(r.requested_tier)} → ${show(r.resolved_tier)} / ${show(r.resolved_model)}: `
      + `${r.workers} workers; input=${show(r.input_tokens.total)}, output=${show(r.output_tokens.total)}, `
      + `summary bytes=${show(r.returned_summary_bytes.total)}, cost=${show(r.cost_usd.total)}; `
      + `used=${r.result_used.yes}, unused=${r.result_used.no}, use unknown=${r.result_used.unknown}`),
    ...(report.tiers.length ? [] : ['No routing observations; spend unknown.'])].join('\n');
}
