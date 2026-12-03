/**
 * Activity Log Types
 *
 * Type definitions for `.aiwg/activity.log` entries. The wire format is
 * frozen by the activity-log rule (`agentic/code/addons/aiwg-utils/rules/activity-log.md`):
 *
 *     ## [YYYY-MM-DD HH:MM] <operation> | <summary>
 *
 * @issue #934
 * @issue #964
 */

import { redactText } from '../governance/redaction.js';

/**
 * Valid operation tokens. The activity-log rule freezes this set;
 * additions require updating the rule too.
 */
export const ACTIVITY_OPERATIONS = [
  'ingest',
  'create',
  'update',
  'delete',
  'query',
  'lint',
  'deploy',
  'archive',
  'promote',
] as const;

export type ActivityOperation = (typeof ACTIVITY_OPERATIONS)[number];

export interface ActivityEntry {
  /** Additive content-free body records; legacy operation headers stay valid. */
  telemetry?: Telemetry[];
  /** UTC timestamp parsed from the line, e.g., 2026-04-28T14:33:00Z. */
  timestamp: Date;
  /** Original raw timestamp string from the line ("YYYY-MM-DD HH:MM"). */
  rawTimestamp: string;
  /** Operation token. */
  operation: ActivityOperation;
  /** One-sentence summary (no leading/trailing whitespace). */
  summary: string;
}

export function isActivityOperation(s: string): s is ActivityOperation {
  return (ACTIVITY_OPERATIONS as readonly string[]).includes(s);
}

/**
 * Format an entry as the canonical wire line (no trailing newline).
 *
 * Wire format: `## [YYYY-MM-DD HH:MM] <operation> | <summary>`
 */
export function formatEntry(entry: { timestamp: Date; operation: ActivityOperation; summary: string;
  telemetry?: Telemetry[] }): string {
  const ts = formatUtcTimestamp(entry.timestamp);
  const header = `## [${ts}] ${entry.operation} | ${entry.summary}`;
  return header + (entry.telemetry?.map(sanitizeTelemetry).filter(value => value !== null).map(value => `\naiwg-telemetry: ${JSON.stringify(value)}`).join('') ?? '');
}

/**
 * Format a Date as the canonical "YYYY-MM-DD HH:MM" UTC timestamp.
 */
export function formatUtcTimestamp(d: Date): string {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const HH = String(d.getUTCHours()).padStart(2, '0');
  const MM = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${HH}:${MM}`;
}

export interface RoutingTelemetry {
  version: 1;
  kind: 'worker-routing';
  id: string;
  session_id: string | null;
  orchestrator: string;
  worker_id: string;
  requested_tier: string | null;
  resolved_tier: string | null;
  /** Resolver selection, not proof of the backend's actual identity. */
  resolved_model: string | null;
  observed_model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  returned_summary_bytes: number | null;
  result_used: boolean | null;
  cost_usd: number | null;
}
export interface OrchestratorContext {
  version: 1;
  kind: 'orchestrator-context';
  session_id: string;
  peak_context_tokens: number | null;
}
export interface WorkerMeasurement {
  usage?: { quality?: string; inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null };
  observedModel?: string | null;
  summary?: string;
  summaryBytes?: number | null;
  resultUsed?: boolean | null;
}
export type Telemetry = RoutingTelemetry | OrchestratorContext;
export const measured = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
export const count = (value: unknown): number | null => Number.isSafeInteger(value) ? measured(value) : null;
export const identifier = (value: unknown): string | null => typeof value === 'string'
  && /^[A-Za-z0-9][A-Za-z0-9_.:/@+%\[\]-]{0,199}$/.test(value)
  && !/^(?:sk-|Bearer)/i.test(value)
  && redactText(value).sensitivity === 'none' ? value : null;

/** Allowlist on both read and write: never serialize caller objects or content. */
export function sanitizeTelemetry(value: unknown): Telemetry | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1) return null;
  if (v.kind === 'orchestrator-context' && identifier(v.session_id)) return {
    version: 1, kind: v.kind, session_id: identifier(v.session_id)!, peak_context_tokens: count(v.peak_context_tokens),
  };
  if (v.kind !== 'worker-routing' || !identifier(v.id)) return null;
  return { version: 1, kind: v.kind, id: identifier(v.id)!, session_id: identifier(v.session_id),
    orchestrator: identifier(v.orchestrator) ?? 'unknown', worker_id: identifier(v.worker_id) ?? 'unknown',
    requested_tier: identifier(v.requested_tier), resolved_tier: identifier(v.resolved_tier),
    resolved_model: identifier(v.resolved_model), observed_model: identifier(v.observed_model),
    input_tokens: count(v.input_tokens), output_tokens: count(v.output_tokens),
    returned_summary_bytes: count(v.returned_summary_bytes), result_used: typeof v.result_used === 'boolean' ? v.result_used : null,
    cost_usd: measured(v.cost_usd) };
}
