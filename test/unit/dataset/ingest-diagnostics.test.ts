import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mkdtemp } from '../../helpers/temp-dir.js';
import { JsonlAdapter } from '../../../src/dataset/adapters.js';
import { AdapterFailure, diagnostic, request, sha256Digest } from '../../../src/dataset/adapter-sdk.js';
import type { AdapterReadEvent } from '../../../src/dataset/adapter-types.js';
import { LocalDatasetExecutionBackend } from '../../../src/dataset/local-execution-backend.js';
import { MemoryDatasetOrchestrationRepository } from '../../../src/dataset/orchestration-repository.js';
import { DatasetOrchestrationService } from '../../../src/dataset/orchestration-service.js';
import type { DatasetRunState } from '../../../src/dataset/orchestration-types.js';
import type { ProcessingPlan } from '../../../src/dataset/types.js';

const record = (ordinal: number): AdapterReadEvent => ({ kind: 'record', record: {
  logicalId: `record:${ordinal}`, ordinal, value: { id: ordinal }, sourceLocator: 'fixture', contentDigest: sha256Digest(String(ordinal)),
} });
const error = { kind: 'diagnostic', diagnostic: diagnostic('read', 'ADAPTER_SCHEMA_DRIFT', 'Malformed source record.') } as const;
const warning: AdapterReadEvent = { kind: 'diagnostic', diagnostic: diagnostic('read', 'ADAPTER_SOURCE_UNAVAILABLE', 'Optional source detail unavailable.', { severity: 'warning' }) };

async function setup(events?: AdapterReadEvent[]) {
  const root = await mkdtemp(join(tmpdir(), 'aiwg-ingest-diagnostics-'));
  const path = join(root, 'records.jsonl');
  await writeFile(path, '{"id":"first"}\nnot-json\n{"id":"last"}\n');
  const adapter = new JsonlAdapter();
  const manifest = adapter.describe();
  const checkpoint = {
    contractVersion: manifest.contractVersion, kind: 'AdapterCheckpoint' as const,
    adapter: { id: manifest.id, version: manifest.version }, sourceIdentity: 'fixture', cursor: '-1',
    schema: manifest.schemas.checkpoint, createdAt: '2026-11-16T00:00:00Z',
  };
  if (events) vi.spyOn(adapter, 'read').mockImplementation(async function* () { yield* events; yield { kind: 'checkpoint', checkpoint: { ...checkpoint, cursor: '2' } }; });
  const repo = new MemoryDatasetOrchestrationRepository();
  const backend = new LocalDatasetExecutionBackend();
  const execute = vi.spyOn(backend, 'execute');
  const service = new DatasetOrchestrationService(repo, { adapter: () => adapter, localBackend: backend });
  expect((await service.source({
    id: 'source:test', revisionId: 'revision:test', adapter: checkpoint.adapter,
    config: { path }, policy: { offline: true, allowedRoot: root }, ...(events ? { checkpoint } : {}),
  })).ok).toBe(true);
  const planned = await service.plan({
    id: 'plan:test', sourceId: 'source:test',
    profile: { contractVersion: 'aiwg.dataset/v1', kind: 'CapabilityProfile', id: 'profile:test', capabilities: [] },
    schemas: [], policy: { privacy: 'internal', intendedUse: ['test'], locality: 'local-only', network: 'offline', authorizationRefs: [] },
    steps: [{ id: 'step:test', operation: 'materialize', implementation: { id: 'local', version: '1' }, configDigest: sha256Digest('config') }],
    artifactClasses: ['regenerable-index'], createdBy: 'test',
  });
  expect(planned.ok).toBe(true);
  const plan = planned.data as ProcessingPlan;
  const ingest = () => service.ingest({ planId: plan.id, planDigest: plan.planDigest.value, idempotencyKey: 'test' });
  return { repo, service, adapter, execute, ingest, plan, path, root };
}

async function expectFailed(x: Awaited<ReturnType<typeof setup>>) {
  const source = structuredClone(await x.repo.getSource('source:test'));
  const result = await x.ingest();
  expect(result.ok).toBe(false);
  expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'ADAPTER_SCHEMA_DRIFT', boundary: 'adapter' })]));
  const state = result.data as DatasetRunState;
  expect(state).toMatchObject({ status: 'failed', freshness: 'stale', receipt: { outcome: 'failed', committed: false, committedRecords: 0, diagnosticCodes: ['ADAPTER_SCHEMA_DRIFT'] } });
  expect(state.endedAt).toBeDefined();
  expect(state.checkpoint).toBeUndefined();
  expect(state.lastCommittedReceipt).toBeUndefined();
  expect(state.receipt?.checkpointAfterId).toBeUndefined();
  expect(x.execute).not.toHaveBeenCalled();
  expect(await x.repo.getSource('source:test')).toEqual(source);
  expect(await x.repo.listArtifactRecords(`artifact:${x.plan.id}`)).toEqual([]);
  expect(await x.repo.getRun(state.runId)).toEqual(state);
  expect((await x.service.verify(state.runId)).ok).toBe(true);
  expect(await x.ingest()).toMatchObject({ ok: false, data: state });
  return state;
}

describe('dataset ingest adapter diagnostics (#4673)', () => {
  it.each([
    ['before', [error, record(0), record(1)]],
    ['between', [record(0), error, record(1)]],
    ['after', [record(0), record(1), error]],
  ] as const)('fails before execution for an error %s records and preserves the source checkpoint', async (_position, events) => {
    await expectFailed(await setup([...events]));
  });

  it('retains warning codes alongside backend codes in a verifiable committed receipt', async () => {
    const x = await setup([record(0), warning, record(1)]);
    x.execute.mockImplementation(async value => ({ ...await LocalDatasetExecutionBackend.prototype.execute.call(new LocalDatasetExecutionBackend(), value), diagnostics: [diagnostic('read', 'ADAPTER_RESOURCE_LIMIT', 'Advisory backend limit.', { severity: 'warning' })] }));
    const result = await x.ingest();
    expect(result.ok).toBe(true);
    const state = result.data as DatasetRunState;
    expect(state).toMatchObject({ status: 'committed', receipt: { committed: true, attemptedRecords: 2, committedRecords: 2, rejectedRecords: 0, diagnosticCodes: ['ADAPTER_SOURCE_UNAVAILABLE', 'ADAPTER_RESOURCE_LIMIT'] } });
    expect(x.execute).toHaveBeenCalledOnce();
    expect((await x.service.verify(state.runId)).ok).toBe(true);
    expect(await x.repo.listArtifactRecords(`artifact:${x.plan.id}`)).toEqual([{ id: 0 }, { id: 1 }]);
  });

  it('records a backend commit claim with an error diagnostic as ambiguous, not committed or failed', async () => {
    const x = await setup([record(0)]);
    x.execute.mockResolvedValue({ outcome: 'committed', attemptedRecords: 1, committedRecords: 1, rejectedRecords: 0, diagnostics: [error.diagnostic], artifact: { id: `artifact:${x.plan.id}`, revisionId: 'test', records: [] } });
    const result = await x.ingest();
    expect(result).toMatchObject({ ok: false, data: { status: 'ambiguous', freshness: 'stale', receipt: { outcome: 'attempted', committed: false, diagnosticCodes: ['ADAPTER_SCHEMA_DRIFT'] } } });
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'ADAPTER_SCHEMA_DRIFT', boundary: 'backend' }));
    expect(await x.ingest()).toMatchObject({ ok: false, data: { status: 'ambiguous' } });
    expect((await x.service.verify((result.data as DatasetRunState).runId)).ok).toBe(true);
    expect(await x.repo.listArtifactRecords(`artifact:${x.plan.id}`)).toEqual([]);
  });

  it('retries a failed read from the preserved checkpoint', async () => {
    const x = await setup([record(0), error]);
    const state = await expectFailed(x);
    const source = structuredClone(await x.repo.getSource('source:test'));
    vi.mocked(x.adapter.read).mockImplementation(async function* (input) {
      expect(input.checkpoint).toEqual(source?.checkpoint);
      yield record(0); yield record(1);
    });
    const result = await x.service.retry(state.runId);
    expect(result).toMatchObject({ ok: true, data: { status: 'committed', attempt: 2, receipt: { committedRecords: 2, diagnosticCodes: [] } } });
  });

  it('finishes a failed run and keeps diagnostic codes when an adapter throws', async () => {
    const x = await setup([record(0)]);
    vi.mocked(x.adapter.read).mockImplementation(async function* () { yield record(0); throw new AdapterFailure(error.diagnostic); });
    await expectFailed(x);
  });

  it('rejects the real malformed JSONL reproduction instead of verifying a partial commit', async () => {
    const x = await setup();
    const events: AdapterReadEvent[] = [];
    for await (const event of x.adapter.read(request('repro', { path: x.path }, { offline: true, allowedRoot: x.root }))) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'diagnostic', diagnostic: expect.objectContaining({ code: 'ADAPTER_SCHEMA_DRIFT', severity: 'error' }) }));
    const state = await expectFailed(x);
    expect(state.receipt?.attemptedRecords).toBe(1);
  });
});
