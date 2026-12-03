// Host observation ingestion for native handoffs that AIWG cannot observe.
import { emitTelemetry, recordOrchestratorContext, sanitizeTelemetry, startWorkerTelemetry } from './routing-telemetry.js';
import { readRoutingActivity, routingReport } from '../cost/routing-report.js';

export async function recordTelemetryFlags(args: string[], cwd: string): Promise<void> {
  const allowed = new Set(['--routing-id', '--session', '--input-tokens', '--output-tokens', '--summary-bytes',
    '--result-used', '--cost-usd', '--observed-model', '--orchestrator-context-tokens', '--start',
    '--worker-id', '--orchestrator', '--requested-tier', '--resolved-tier', '--resolved-model']);
  const values: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--start') { values['--start'] = 'true'; continue; }
    if (!allowed.has(args[i]) || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Telemetry requires named flags with values.');
    values[args[i]] = args[++i];
  }
  if (values['--start']) {
    if (values['--routing-id'] || !values['--session'] || !values['--worker-id']
      || !['mission', 'mc', 'flow', 'ralph', 'team'].includes(values['--orchestrator'])) throw new Error('--start requires --session, --worker-id and --orchestrator; omit --routing-id.');
    const nullable = (name: string) => values[name] === 'unknown' ? null : values[name] ?? null;
    const candidate = { version: 1, kind: 'worker-routing', id: 'validation', session_id: values['--session'], worker_id: values['--worker-id'],
      orchestrator: values['--orchestrator'], requested_tier: nullable('--requested-tier'), resolved_tier: nullable('--resolved-tier'), resolved_model: nullable('--resolved-model') };
    const safe = sanitizeTelemetry(candidate);
    if (!safe || safe.kind !== 'worker-routing' || !safe.session_id || safe.worker_id !== candidate.worker_id
      || safe.resolved_model !== candidate.resolved_model) throw new Error('Invalid routing identifiers.');
    // Start and observation updates are separate operations, so an invalid
    // measurement cannot leave a half-written dispatch record.
    if (Object.keys(values).some(key => !['--start', '--session', '--worker-id', '--orchestrator', '--requested-tier', '--resolved-tier', '--resolved-model'].includes(key))) throw new Error('Use --routing-id to add measurements after --start.');
    const entry = await startWorkerTelemetry({ orchestrator: safe.orchestrator, workerId: safe.worker_id,
      requested_tier: safe.requested_tier, resolved_tier: safe.resolved_tier, resolved_model: safe.resolved_model }, safe.session_id, cwd);
    console.log(JSON.stringify(entry));
    return;
  }
  const numeric = (name: string, integer = true) => {
    const raw = values[name];
    if (raw === undefined || raw === 'unknown') return null;
    const n = Number(raw);
    if (!raw.trim() || !Number.isFinite(n) || n < 0 || integer && !Number.isSafeInteger(n)) throw new Error(`${name} requires a nonnegative ${integer ? 'integer' : 'number'} or unknown.`);
    return n;
  };
  const session = values['--session'];
  const id = values['--routing-id'];
  const context = values['--orchestrator-context-tokens'];
  if (!id && Object.keys(values).some(key => !['--session', '--orchestrator-context-tokens'].includes(key))) throw new Error('Worker observations require --routing-id.');
  if (!id && context === undefined) throw new Error('Provide --routing-id or --orchestrator-context-tokens with --session.');
  // Validate everything before writing either observation.
  const report = routingReport(await readRoutingActivity(cwd));
  const entry = id ? report.workers.find(row => row.id === id) : undefined;
  if (id && !entry) throw new Error('Unknown routing ID; record a dispatch before adding observations.');
  if (session && entry?.session_id !== session && entry) throw new Error('Routing ID belongs to another session.');
  if (context !== undefined && (!session || !sanitizeTelemetry({ version: 1, kind: 'orchestrator-context', session_id: session }))) throw new Error('Context observation requires a valid --session.');
  const peak = context === undefined ? null : numeric('--orchestrator-context-tokens');
  const fields = { '--input-tokens': 'input_tokens', '--output-tokens': 'output_tokens',
    '--summary-bytes': 'returned_summary_bytes', '--cost-usd': 'cost_usd' } as const;
  if (entry) {
    for (const [flag, field] of Object.entries(fields)) if (values[flag] !== undefined) entry[field as typeof fields[keyof typeof fields]] = numeric(flag, flag !== '--cost-usd');
    if (values['--result-used'] !== undefined) {
      if (!['true', 'false', 'unknown'].includes(values['--result-used'])) throw new Error('--result-used requires true, false or unknown.');
      entry.result_used = values['--result-used'] === 'unknown' ? null : values['--result-used'] === 'true';
    }
    if (values['--observed-model'] !== undefined) entry.observed_model = values['--observed-model'];
    await emitTelemetry(entry, cwd);
  }
  if (context !== undefined) await recordOrchestratorContext(session!, [peak], cwd);
}
