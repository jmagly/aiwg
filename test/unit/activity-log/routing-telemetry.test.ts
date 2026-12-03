import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emitTelemetry, finishWorkerTelemetry, nativeWorkerMeasurement, parseTelemetry,
  recordOrchestratorContext, sanitizeTelemetry, startWorkerTelemetry } from '../../../src/activity-log/routing-telemetry.js';
import { recordTelemetryFlags } from '../../../src/activity-log/telemetry-cli.js';
import { routingReport } from '../../../src/cost/routing-report.js';
import { costReportHandler } from '../../../src/cli/handlers/cost-report.js';
import { metricsTokensHandler } from '../../../src/cli/handlers/metrics-tokens.js';
import { main } from '../../../src/activity-log/cli.js';
import { initStorage, resolveStorage, resetStorage } from '../../../src/storage/index.js';

let root: string;
const route = { orchestrator: 'mission', workerId: 'read', requested_tier: 'economy', resolved_tier: 'standard', resolved_model: 'fixture/model' };
const context = (args: string[]) => ({ cwd: root, frameworkRoot: root, args, rawArgs: args });
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'telemetry-2651-')); vi.stubEnv('HOME', root); });
afterEach(async () => { resetStorage(); vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe('content-free routing observations and reports', () => {
  it('keeps unknown, measured zero, UTF-8 size, use and selected vs observed identity distinct', async () => {
    const entry = await startWorkerTelemetry(route, 'session-a', root);
    expect(entry).toMatchObject({ input_tokens: null, output_tokens: null, result_used: null, cost_usd: null, observed_model: null });
    await finishWorkerTelemetry(entry, { usage: { quality: 'reported', inputTokens: 0, outputTokens: 12, costUsd: 0.03 }, summary: 'é🙂', resultUsed: false, observedModel: 'fixture/actual' }, root);
    const content = await readFile(join(root, '.aiwg/activity.log'), 'utf8');
    expect(content).not.toContain('é🙂');
    const report = routingReport(content);
    expect(report.workers).toHaveLength(1);
    expect(report.workers[0]).toMatchObject({ input_tokens: 0, output_tokens: 12, returned_summary_bytes: 6, result_used: false, observed_model: 'fixture/actual' });
    expect(report.tiers[0]).toMatchObject({ requested_tier: 'economy', resolved_tier: 'standard', input_tokens: { total: 0 }, cost_usd: { total: 0.03 } });
    await startWorkerTelemetry(route, 'session-b', root);
    const mixed = routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8'));
    expect(mixed.tiers[0].cost_usd).toEqual({ total: null, reported_subtotal: 0.03, unknown_workers: 1 });
    expect(mixed.sessions).toContainEqual({ session_id: 'session-b', peak_context_tokens: null });
    expect(routingReport(content, 'absent').workers).toEqual([]);
    await finishWorkerTelemetry(entry, { resultUsed: true });
    await finishWorkerTelemetry(entry, {});
    expect(entry.result_used).toBe(true);
  });

  it('rejects estimates and malformed numbers, and drops prompts, outputs and credential fields', async () => {
    const entry = await startWorkerTelemetry(route, null);
    await finishWorkerTelemetry(entry, { usage: { quality: 'estimated', inputTokens: 99, outputTokens: 99, costUsd: 2 } });
    expect(entry.input_tokens).toBeNull();
    expect(entry.cost_usd).toBeNull();
    const safe = sanitizeTelemetry({ ...entry, input_tokens: -2, output_tokens: 1.5, cost_usd: Infinity,
      resolved_model: 'sk-should-not-store', prompt: 'private-prompt', output: 'private-output', secret: 'private-secret' });
    expect(safe).toMatchObject({ input_tokens: null, output_tokens: null, resolved_model: null, cost_usd: null });
    expect(JSON.stringify(safe)).not.toMatch(/private-|sk-should/);
    expect(sanitizeTelemetry({ ...entry, observed_model: 'github_pat_fixturecredential',
      worker_id: 'ghp_fixturecredential' })).toMatchObject({ observed_model: null, worker_id: 'unknown' });
    expect(parseTelemetry('legacy\naiwg-telemetry: broken\naiwg-telemetry: {}')).toEqual([]);
    expect(sanitizeTelemetry(null)).toBeNull();
    expect(sanitizeTelemetry({ version: 2 })).toBeNull();
    expect(sanitizeTelemetry({ version: 1, kind: 'other' })).toBeNull();
  });

  it('records context high-water marks through compaction and retains unknown sessions', async () => {
    expect(await recordOrchestratorContext('unknown', [], root)).toBeNull();
    expect(await recordOrchestratorContext('s', [90, 120, 80], root)).toBe(120);
    await recordOrchestratorContext('s', [30], root);
    const report = routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8'));
    expect(report.sessions).toEqual([{ session_id: 'unknown', peak_context_tokens: null }, { session_id: 's', peak_context_tokens: 120 }]);
    expect(await recordOrchestratorContext('s', [5], root)).toBe(120);
  });

  it('runs both public report handlers offline with flags and session filtering', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    await startWorkerTelemetry(route, 's', root);
    await recordOrchestratorContext('s', [1200], root);
    const cost = await costReportHandler.execute(context(['--by-tier', '--session', 's', '--json']));
    expect(cost.exitCode).toBe(0);
    expect(JSON.parse(cost.message!).tiers[0].cost_usd.total).toBeNull();
    const tokens = await metricsTokensHandler.execute(context(['--orchestrator-context', '--json']));
    expect(JSON.parse(tokens.message!).sessions).toEqual([{ session_id: 's', peak_context_tokens: 1200 }]);
    expect((await metricsTokensHandler.execute(context(['--orchestrator-context']))).message).toContain('s: 1200');
    expect((await costReportHandler.execute(context(['--by-tier']))).message).toContain('cost=unknown');
    expect((await costReportHandler.execute(context(['--by-tier', '--fleet']))).exitCode).toBe(2);
    expect((await costReportHandler.execute(context(['--by-tier', '--session']))).exitCode).toBe(2);
    expect((await metricsTokensHandler.execute(context(['--orchestrator-context', 's']))).exitCode).toBe(2);
    expect((await metricsTokensHandler.execute(context([]))).exitCode).toBe(2);
    expect((await metricsTokensHandler.execute(context(['--help']))).message).toContain('--orchestrator-context');
    expect((await costReportHandler.execute(context(['--help']))).message).toContain('--by-tier');
    expect((await costReportHandler.execute(context(['--by-tier', '--activity-log', 'absent']))).exitCode).toBe(1);
    await writeFile(join(root, 'legacy.log'), 'old log without telemetry');
    expect((await costReportHandler.execute(context(['--by-tier', '--activity-log', 'legacy.log']))).message).toContain('spend unknown');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('starts a host-native route with flags and returns its attempt ID', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await recordTelemetryFlags(['--start', '--session', 'native', '--worker-id', 'node', '--orchestrator', 'flow', '--requested-tier', 'unknown', '--resolved-tier', 'standard', '--resolved-model', 'fixture/model'], root);
    const entry = JSON.parse(output.mock.calls[0][0]);
    expect(entry).toMatchObject({ session_id: 'native', worker_id: 'node', requested_tier: null, resolved_model: 'fixture/model' });
    for (const flags of [['--start'], ['--start', '--session', 's', '--worker-id', 'n', '--orchestrator', 'flow', '--result-used', 'true'], ['--start', '--session', 's', '--worker-id', 'n', '--orchestrator', 'flow', '--resolved-model', 'sk-secret']]) await expect(recordTelemetryFlags(flags, root)).rejects.toThrow();
  });

  it('updates native handoffs through flags without storing their content', async () => {
    const entry = await startWorkerTelemetry(route, 's', root);
    await recordTelemetryFlags(['--routing-id', entry.id, '--session', 's', '--input-tokens', '0', '--output-tokens', 'unknown', '--summary-bytes', '42', '--result-used', 'true', '--cost-usd', '0.1', '--observed-model', 'fixture/live', '--orchestrator-context-tokens', '123'], root);
    const report = routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8'));
    expect(report.workers[0]).toMatchObject({ input_tokens: 0, output_tokens: null, returned_summary_bytes: 42, result_used: true });
    expect(report.sessions[0].peak_context_tokens).toBe(123);
    for (const args of [[], ['plain'], ['--routing-id', 'missing'], ['--routing-id', entry.id, '--session', 'other'], ['--orchestrator-context-tokens', '2'], ['--session', 's', '--orchestrator-context-tokens', '-2'], ['--routing-id', entry.id, '--input-tokens', '2.5'], ['--routing-id', entry.id, '--result-used', 'yes']]) await expect(recordTelemetryFlags(args, root)).rejects.toThrow();
  });

  it('honors opt-out and configured external roots without changing another project registry', async () => {
    await initStorage(root);
    const first = await resolveStorage('activity_log');
    const other = join(root, 'other');
    await mkdir(join(other, '.aiwg'), { recursive: true });
    await writeFile(join(other, '.aiwg/storage.config'), JSON.stringify({ version: '1', roots: { activity_log: 'custom' } }));
    await startWorkerTelemetry(route, 's', other);
    expect(await readFile(join(other, 'custom/activity.log'), 'utf8')).toContain('aiwg-telemetry:');
    expect(await resolveStorage('activity_log')).toBe(first);
    vi.stubEnv('AIWG_SKIP_ACTIVITY_LOG', 'true');
    await startWorkerTelemetry(route, 'skipped', root);
    await expect(readFile(join(root, '.aiwg/activity.log'))).rejects.toMatchObject({ code: 'ENOENT' });
    vi.stubEnv('AIWG_SKIP_ACTIVITY_LOG', 'false');
    await mkdir(join(root, '.aiwg'), { recursive: true });
    await writeFile(join(root, '.aiwg/storage.config'), '{broken');
    const error = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await startWorkerTelemetry(route, 'unavailable', root);
    expect(error).toHaveBeenCalledWith('activity-log: orchestration telemetry unavailable\n');
    await emitTelemetry({ version: 8 } as any, root);
  });

  it('preserves structured observations through the existing rotation mechanism', async () => {
    await initStorage(root);
    const entry = await startWorkerTelemetry(route, 'rotated', root);
    await finishWorkerTelemetry(entry, { summary: 'bounded', usage: { quality: 'reported', inputTokens: 12 } }, root);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await main(['rotate', '--keep-last', '1', '--to', 'archive.log'], root);
    const archived = await readFile(join(root, '.aiwg/archive.log'), 'utf8');
    const live = await readFile(join(root, '.aiwg/activity.log'), 'utf8');
    expect(routingReport(archived).workers[0].id).toBe(entry.id);
    expect(routingReport(live).workers[0]).toMatchObject({ id: entry.id, input_tokens: 12, returned_summary_bytes: 7 });
  });

  it('does not substitute a global observed flag or total token count for missing individual counts', () => {
    expect(nativeWorkerMeasurement({ tokenUsageObserved: true, inputTokens: 0, outputTokens: 0, totalTokens: 10 })).toMatchObject({ usage: { inputTokens: null, outputTokens: null, costUsd: null } });
    expect(nativeWorkerMeasurement({ inputTokensObserved: true, outputTokensObserved: true, inputTokens: 5, outputTokens: 0, costObserved: true, costUsd: 0, returnedSummaryBytes: 20 })).toMatchObject({ usage: { inputTokens: 5, outputTokens: 0, costUsd: 0 }, summaryBytes: 20 });
  });
});
