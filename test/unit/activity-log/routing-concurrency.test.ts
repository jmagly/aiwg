// Parallel conductor children must append whole observations, even without atomic adapter append.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as storage from '../../../src/storage/index.js';
import { finishWorkerTelemetry, parseTelemetry, startWorkerTelemetry } from '../../../src/activity-log/routing-telemetry.js';
import { routingReport } from '../../../src/cost/routing-report.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'routing-parallel-')); vi.stubEnv('HOME', root); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe('parallel activity-log telemetry appends', () => {
  it.each(['filesystem-append', 'read-write-fallback'])('retains every complete record with %s', async backend => {
    let content = '';
    if (backend === 'read-write-fallback') {
      // Deliberately racy adapter: without serialization each reader sees the
      // same old bytes, so concurrent read/replace calls lose observations.
      vi.spyOn(storage, 'resolveStorage').mockImplementation(async subsystem => {
        expect(subsystem).toBe('activity_log');
        return { read: async () => { const snapshot = content; await setImmediate(); return snapshot; },
          write: async (_path, bytes) => { await setImmediate(); content = bytes; },
          list: async () => [], delete: async () => {} };
      });
    }
    await Promise.all(Array.from({ length: 64 }, async (_, i) => {
      const entry = await startWorkerTelemetry({ orchestrator: 'mission', workerId: `parallel-${i}`,
        requested_tier: 'standard', resolved_tier: 'standard', resolved_model: 'fixture/model' }, 'shared-session', root);
      await finishWorkerTelemetry(entry, { summary: `summary-${i}`, usage: { quality: 'reported', inputTokens: i, outputTokens: i + 1 } }, root);
    }));
    if (backend === 'filesystem-append') content = await readFile(join(root, '.aiwg/activity.log'), 'utf8');
    const lines = content.split('\n').filter(line => line.startsWith('aiwg-telemetry: '));
    // Parse each line independently so broken or interleaved records cannot be silently dropped.
    for (const line of lines) expect(() => JSON.parse(line.slice('aiwg-telemetry: '.length))).not.toThrow();
    expect(lines).toHaveLength(128);
    expect(parseTelemetry(content)).toHaveLength(128);
    const report = routingReport(content);
    expect(report.workers).toHaveLength(64);
    expect(new Set(report.workers.map(row => row.id)).size).toBe(64);
    for (let i = 0; i < 64; i++) expect(report.workers.find(row => row.worker_id === `parallel-${i}`))
      .toMatchObject({ input_tokens: i, output_tokens: i + 1, returned_summary_bytes: Buffer.byteLength(`summary-${i}`) });
  });

  it('does not poison later appends after a rejected write', async () => {
    const resolve = vi.spyOn(storage, 'resolveStorage');
    resolve.mockRejectedValueOnce(new Error('adapter unavailable'));
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const route = { orchestrator: 'mission', workerId: 'retry', requested_tier: null, resolved_tier: null, resolved_model: null };
    await startWorkerTelemetry(route, 'session', root);
    resolve.mockRestore();
    const entry = await startWorkerTelemetry(route, 'session', root);
    expect(routingReport(await readFile(join(root, '.aiwg/activity.log'), 'utf8')).workers.map(r => r.id)).toEqual([entry.id]);
  });
});
