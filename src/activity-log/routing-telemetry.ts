// Numeric, content-free observations in the existing project activity log (#2651).
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { resolveStorage } from '../storage/index.js';
import { formatEntry, sanitizeTelemetry, count, identifier, measured, type RoutingTelemetry, type OrchestratorContext, type WorkerMeasurement, type Telemetry } from './types.js';
export { sanitizeTelemetry, measured } from './types.js';
export type { RoutingTelemetry, OrchestratorContext, WorkerMeasurement, Telemetry } from './types.js';

type Route = { orchestrator: string; workerId: string; requested_tier: string | null;
  resolved_tier: string | null; resolved_model: string | null };
const PREFIX = 'aiwg-telemetry: ';
// Serialize complete entries, including read/write fallback, for parallel workers
// in this process. Across processes the backend must provide atomic append.
const writes = new Map<string, Promise<void>>();
function unavailable() {
  try { process.stderr.write('activity-log: orchestration telemetry unavailable\n'); } catch { /* Even diagnostics are optional. */ }
}
function enabled(cwd?: string): cwd is string {
  return !!cwd && !/^(?!0$|false$).+/i.test((process.env.AIWG_SKIP_ACTIVITY_LOG ?? '').trim());
}
/** Canonical header stays unchanged; no telemetry enters conductor ledgers. */
export async function emitTelemetry(value: Telemetry, cwd?: string): Promise<void> {
  try {
    const safe = sanitizeTelemetry(value);
    if (!safe || !enabled(cwd)) return;
    const content = '\n' + formatEntry({ timestamp: new Date(), operation: 'update', summary: 'Orchestration telemetry' })
      + '\n' + PREFIX + JSON.stringify(safe) + '\n';
    const key = resolve(cwd);
    const pending = (writes.get(key) ?? Promise.resolve()).then(async () => {
      const storage = await resolveStorage('activity_log', cwd);
      if (storage.append) await storage.append('activity.log', content);
      else await storage.write('activity.log', ((await storage.read('activity.log')) ?? '') + content);
    }).catch(unavailable);
    writes.set(key, pending);
    try { await pending; } finally { if (writes.get(key) === pending) writes.delete(key); }
  } catch { unavailable(); }
}

export async function startWorkerTelemetry(route: Route, sessionId: string | null, cwd?: string) {
  const entry = sanitizeTelemetry({ version: 1, kind: 'worker-routing', id: randomUUID(), session_id: sessionId,
    orchestrator: route?.orchestrator, worker_id: route?.workerId, requested_tier: route?.requested_tier,
    resolved_tier: route?.resolved_tier, resolved_model: route?.resolved_model }) as RoutingTelemetry;
  await emitTelemetry(entry, cwd);
  return entry;
}

export async function finishWorkerTelemetry(entry: RoutingTelemetry | undefined, result: WorkerMeasurement | null = {}, cwd?: string) {
  try {
    if (!entry) return;
    const usage = result?.usage?.quality === 'reported' ? result.usage : undefined;
    Object.assign(entry, { input_tokens: count(usage?.inputTokens), output_tokens: count(usage?.outputTokens),
      cost_usd: measured(usage?.costUsd), observed_model: identifier(result?.observedModel),
      returned_summary_bytes: typeof result?.summary === 'string' ? Buffer.byteLength(result.summary, 'utf8') : count(result?.summaryBytes),
      result_used: result?.resultUsed === undefined ? entry.result_used
        : typeof result.resultUsed === 'boolean' ? result.resultUsed : null });
    await emitTelemetry(entry, cwd);
  } catch { unavailable(); }
  return entry;
}

export function parseTelemetry(content: string): Telemetry[] {
  return content.split('\n').flatMap(line => {
    if (!line.startsWith(PREFIX)) return [];
    try { const value = sanitizeTelemetry(JSON.parse(line.slice(PREFIX.length))); return value ? [value] : []; }
    catch { return []; }
  });
}

/** Resume observations come only from activity_log, scoped to this session. */
export async function readSessionTelemetry(sessionId: string, cwd?: string): Promise<Telemetry[]> {
  try {
    if (!enabled(cwd)) return [];
    await writes.get(resolve(cwd));
    const storage = await resolveStorage('activity_log', cwd);
    return parseTelemetry((await storage.read('activity.log')) ?? '').filter(r => r.session_id === sessionId);
  } catch { unavailable(); return []; }
}

export async function latestWorkerTelemetry(sessionId: string, cwd?: string, workerId?: string) {
  const records = await readSessionTelemetry(sessionId, cwd);
  const workers = new Map<string, RoutingTelemetry>();
  for (const record of records) if (record.kind === 'worker-routing') workers.set(record.id, record);
  return [...workers.values()].filter(r => workerId === undefined || r.worker_id === workerId).at(-1);
}

/** Observed high-water mark only; never cumulative worker input. */
export async function recordOrchestratorContext(sessionId: string, samples: unknown[], cwd?: string) {
  const records = await readSessionTelemetry(sessionId, cwd);
  const known = [...records.filter(r => r.kind === 'orchestrator-context').map(r => r.peak_context_tokens), ...samples]
    .map(count).filter((n): n is number => n !== null);
  const entry: OrchestratorContext = { version: 1, kind: 'orchestrator-context', session_id: sessionId,
    peak_context_tokens: known.length ? known.reduce((peak, value) => Math.max(peak, value), 0) : null };
  await emitTelemetry(entry, cwd);
  return entry.peak_context_tokens;
}

/** Stream parsers explicitly mark each observed field; absent counters stay unknown. */
export function nativeWorkerMeasurement(result: Record<string, unknown> | null = {}): WorkerMeasurement {
  return { usage: result?.reportedUsage && typeof result.reportedUsage === 'object' ? result.reportedUsage as WorkerMeasurement['usage'] : { quality: 'reported',
    inputTokens: result?.inputTokensObserved === true ? count(result.inputTokens) : null,
    outputTokens: result?.outputTokensObserved === true ? count(result.outputTokens) : null,
    costUsd: result?.costObserved === true ? measured(result.costUsd) : null },
    summary: typeof result?.summary === 'string' ? result.summary : undefined, summaryBytes: count(result?.returnedSummaryBytes) };
}

export interface WorkerTelemetryResult {
  output?: string;
  usage?: WorkerMeasurement['usage'];
  resultUsed?: boolean | null;
  workerResult?: { worker: { summary: string } | null; execution: { usage: WorkerMeasurement['usage']; observedModel: string | null } };
}
export type ObserveOrchestratorContext = () => number | null | Promise<number | null>;
async function sample(observer?: ObserveOrchestratorContext) {
  try { return typeof observer === 'function' ? count(await observer()) : null; } catch { return null; }
}

/** Return the original value/error untouched, even for malformed host results. */
export async function runRoutedWorker<T>(invocation: { routing?: Route },
  sessionId: string, run: () => T | Promise<T>, cwd?: string, observer?: ObserveOrchestratorContext): Promise<T> {
  const telemetry = await startWorkerTelemetry(invocation?.routing ?? { orchestrator: 'unknown', workerId: 'unknown', requested_tier: null, resolved_tier: null, resolved_model: null }, sessionId, cwd);
  const before = await sample(observer);
  try {
    const result = await run();
    try {
      const value = result as WorkerTelemetryResult | null | undefined;
      await finishWorkerTelemetry(telemetry, { usage: value?.workerResult?.execution?.usage ?? value?.usage,
        observedModel: value?.workerResult?.execution?.observedModel,
        summary: value?.workerResult?.worker?.summary ?? value?.output, resultUsed: value?.resultUsed }, cwd);
    } catch { unavailable(); }
    return result;
  } finally {
    await recordOrchestratorContext(sessionId, [before, await sample(observer)], cwd);
  }
}

/** Selection proves incorporation; do not mutate or persist telemetry in the ledger. */
export async function completeConductorTelemetry(ledger: { missionId: string; bestOutput?: { cycleId: string } },
  cwd?: string, observer?: ObserveOrchestratorContext) {
  if (ledger.bestOutput) await markLatestWorkerTelemetry(ledger.missionId, ledger.bestOutput.cycleId, cwd);
  await recordOrchestratorContext(ledger.missionId, [await sample(observer)], cwd);
}

/** Call only after actual binding/consumption, independently of acceptance. */
export async function markLatestWorkerTelemetry(sessionId: string, workerId: string | undefined, cwd?: string) {
  const entry = await latestWorkerTelemetry(sessionId, cwd, workerId);
  if (entry && entry.result_used !== true) {
    entry.result_used = true;
    await emitTelemetry(entry, cwd);
  }
}
