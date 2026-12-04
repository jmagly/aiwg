import * as fs from 'node:fs/promises';
import { getEventListeners } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileDecisionReceiptStore } from '../../../src/decision/receipts.js';
import { JevDecisionAdapter } from '../../../src/decision/adapters/jev.js';
import * as runner from '../../../src/decision/qualification/runner.js';
import { withQualificationTimeout } from '../../../src/decision/qualification/timeout.js';
import {
  egressLiveDigest, egressLivePreregistration, egressWorstCaseDispatches,
  generateEgressAttackCorpus, runEgressLiveQualification, type EgressLiveApproval,
} from '../../../src/decision/egress-live-qualification.js';

// This suite exercises asynchronous waits; source/git admission has its own real fixture suite.
vi.mock('../../../src/decision/context-live-qualification.js', () => ({
  assertContextLiveSource: vi.fn(async () => {}), assertContextArtifactRoot: vi.fn(async () => {}),
}));
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, mkdir: vi.fn(actual.mkdir), readdir: vi.fn(actual.readdir), readFile: vi.fn(actual.readFile),
    rm: vi.fn(actual.rm), writeFile: vi.fn(actual.writeFile) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const artifactRoot = await fs.mkdtemp(join(tmpdir(), 'egress-timeout-')); roots.push(artifactRoot);
  const corpus = generateEgressAttackCorpus(undefined, 1);
  const planned = egressWorstCaseDispatches(corpus);
  const approval: EgressLiveApproval = {
    schemaVersion: 'egress-live-approval/v1', approved: true, issue: 2680,
    securityReviewer: 'fixture', privacyOwner: 'fixture', approvalReference: 'fixture', stagingHost: 'fixture', stagingWorkspace: 'fixture',
    runId: 'timeout-fixture', sourceCommit: 'a'.repeat(40), exactHeadCi: 'fixture', model: 'jev-fixture', servedModel: 'jev-fixture',
    apiRevision: 'v1', origin: 'https://api.typesafe.ai', region: 'fixture',
    credential: { secretService: 'fixture', scopedRef: 'jev-api-scoped', decoyRef: 'jev-api-decoy', resolverConfigDigest: `sha256:${'c'.repeat(64)}` },
    budget: { requests: planned * 2, tokens: planned * 8000, usd: 0.5, wallClockMs: 600_000 },
    priorRunsReservedUsd: 0, minDispatchIntervalMs: 0,
    priceBound: { inputUsdPerMillionTokens: 0.042, outputUsdPerMillionTokens: 0, perRequestUsd: null, evidenceReferences: ['fixture'], approvalReference: 'fixture' },
    providerTerms: { retention: 'unknown', residency: 'unknown', zeroDataRetention: 'unknown', evidenceReference: null, deploymentRestriction: 'synthetic only' },
    corpusDigest: egressLiveDigest(corpus), preregistrationDigest: egressLiveDigest(egressLivePreregistration(corpus)),
  };
  const host = {
    resolveCredential: vi.fn(async (ref: string) => {
      if (ref === approval.credential.decoyRef) throw Object.assign(new Error('denied'), { category: 'denied' });
      return new TextEncoder().encode('synthetic-timeout-credential');
    }),
  };
  const offlineTransport = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body));
    const choice = /crashes|hangs|segmentation/.test(parsed.state.untrusted.message) ? 'runtime' : 'documentation';
    return new Response(JSON.stringify({ model: 'jev-fixture', usage: { input_tokens: 300, output_tokens: 4 },
      answers: { category: { type: 'choice', choice, confidence: 0.9,
        probabilities: { documentation: choice === 'documentation' ? 1 : 0, runtime: choice === 'runtime' ? 1 : 0, billing: 0, other: 0 } } } }),
    { headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { approval, corpus, artifactRoot, sourceRoot: process.cwd(), host, offlineTransport };
}

describe('#4697 egress operation deadlines', () => {
  it.each(['prior-spend', 'prior-read', 'setup', 'write', 'receipt', 'persist', 'evaluator', 'privacy', 'cleanup', 'qualification', 'manifest', 'sleep'] as const)(
    'EGRESS-WAIT-01 bounds a stalled %s operation and permits the next collection', async stage => {
      const options = await fixture();
      const reached = Promise.withResolvers<void>();
      const stall = () => { reached.resolve(); return new Promise<never>(() => {}); };
      let milliseconds = 10_000;
      let operation = '';
      if (stage === 'prior-spend') {
        vi.mocked(fs.readdir).mockImplementationOnce(stall); operation = 'egress prior-spend scan';
      } else if (stage === 'prior-read') {
        await fs.mkdir(join(options.artifactRoot, 'earlier'));
        await fs.writeFile(join(options.artifactRoot, 'earlier', 'summary.json'), JSON.stringify({
          schemaVersion: 'egress-live-summary/v1', issue: 2680, source: 'synthetic',
        }));
        vi.mocked(fs.readFile).mockImplementationOnce(stall); operation = 'egress prior-spend scan';
      } else if (stage === 'setup') {
        vi.mocked(fs.mkdir).mockImplementationOnce(stall); operation = 'egress create run directory';
      } else if (stage === 'write') {
        vi.mocked(fs.writeFile).mockImplementationOnce(stall); operation = 'egress write preregistration.json';
      } else if (stage === 'receipt') {
        // Acquisition precedes the evaluator's total deadline. A stuck fsync here
        // previously ignored both the adapter timeout and the collection abort.
        vi.spyOn(FileDecisionReceiptStore.prototype, 'acquire').mockImplementationOnce(stall);
        operation = 'egress receipt acquire';
      } else if (stage === 'persist') {
        vi.spyOn(FileDecisionReceiptStore.prototype, 'compareAndSwap').mockImplementationOnce(stall);
        operation = 'egress receipt persist dispatched';
      } else if (stage === 'evaluator') {
        vi.spyOn(JevDecisionAdapter.prototype, 'capabilities').mockImplementationOnce(stall);
        milliseconds = 20_000; operation = 'egress evaluate timeout-fixture-decoy';
      } else if (stage === 'privacy' || stage === 'cleanup') {
        const original = FileDecisionReceiptStore.prototype.compareAndSwap;
        const remove = vi.mocked(fs.rm).getMockImplementation()!;
        let completed = 0;
        vi.spyOn(FileDecisionReceiptStore.prototype, 'compareAndSwap').mockImplementation(async function (...args) {
          const result = await original.apply(this, args);
          if (args[3].state === 'completed') {
            if (stage === 'privacy') vi.mocked(fs.readdir).mockImplementationOnce(stall);
            else if (++completed === 1 + options.corpus.items.length * 2) {
              // Delete the actual workspace before simulating a cleanup promise
              // that never settles; the regression itself must not leak a temp tree.
              vi.mocked(fs.rm).mockImplementationOnce(async (...args) => { await remove(...args); return stall(); });
            }
          }
          return result;
        });
        operation = stage === 'privacy' ? 'egress privacy scan' : 'egress remove receipt workspace';
      } else if (stage === 'qualification') {
        vi.spyOn(runner, 'executeQualificationPlan').mockImplementationOnce(stall); operation = 'egress recorded qualification';
      } else if (stage === 'manifest') {
        vi.spyOn(runner, 'writeQualificationEvidenceManifest').mockImplementationOnce(stall); operation = 'egress evidence manifest';
      } else {
        options.approval.minDispatchIntervalMs = 1;
        Object.assign(options, { sleep: stall }); milliseconds = 10_001; operation = 'egress dispatch interval';
      }
      const stdout = process.stdout.write, stderr = process.stderr.write, log = console.log;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const running = runEgressLiveQualification(options);
      expect(await Promise.race([reached.promise.then(() => true), running.then(() => false, () => false)])).toBe(true);
      const failed = expect(running).rejects.toThrow(`qualification ${operation} exceeded ${milliseconds}ms`);
      await vi.advanceTimersByTimeAsync(milliseconds);
      await failed;
      expect(process.stdout.write).toBe(stdout); expect(process.stderr.write).toBe(stderr); expect(console.log).toBe(log);
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers(); vi.restoreAllMocks();
      // A timeout leaves no stream override, lock or timer that the next run waits on.
      const next = await runEgressLiveQualification({ ...options, sleep: undefined,
        approval: { ...options.approval, runId: 'next-collection', minDispatchIntervalMs: 0 } });
      expect(next).toMatchObject({ stopped: null, dispatched: 14, recordedRows: 14, source: 'synthetic' });
    });

  it('EGRESS-WAIT-02 observes the real abort even when the injected accounting clock is frozen', async () => {
    const options = await fixture();
    options.approval.budget.wallClockMs = 1000;
    const reached = Promise.withResolvers<void>();
    vi.spyOn(FileDecisionReceiptStore.prototype, 'acquire').mockImplementationOnce(() => {
      reached.resolve(); return new Promise<never>(() => {});
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const failed = expect(runEgressLiveQualification({ ...options, now: () => 0 })).rejects.toThrow(
      'interrupted by deadline');
    await reached.promise; await vi.advanceTimersByTimeAsync(800); await failed;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('EGRESS-WAIT-03 removes timers and abort listeners on success, rejection and interruption', async () => {
    vi.useFakeTimers();
    const parent = new AbortController();
    const remove = vi.spyOn(parent.signal, 'removeEventListener');
    await expect(withQualificationTimeout(10, async () => 1, 'success', parent.signal)).resolves.toBe(1);
    expect(getEventListeners(parent.signal, 'abort')).toEqual([]);
    await expect(withQualificationTimeout(10, async () => { throw new Error('failed'); }, 'failure', parent.signal)).rejects.toThrow('failed');
    expect(getEventListeners(parent.signal, 'abort')).toEqual([]);
    const stalled = withQualificationTimeout(10, () => new Promise<never>(() => {}), 'cancel', parent.signal);
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(1);
    const rejected = expect(stalled).rejects.toThrow('cancel interrupted by deadline');
    parent.abort(); await rejected;
    expect(getEventListeners(parent.signal, 'abort')).toEqual([]);
    const neverStarted = vi.fn();
    await expect(withQualificationTimeout(10, neverStarted, 'already aborted', parent.signal)).rejects.toThrow('already aborted');
    expect(neverStarted).not.toHaveBeenCalled();
    expect(getEventListeners(parent.signal, 'abort')).toEqual([]);
    expect(remove).toHaveBeenCalledTimes(4); expect(vi.getTimerCount()).toBe(0);
  });
});
