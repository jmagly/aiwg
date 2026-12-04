import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
EGRESS_LIVE_ENV_GATE,
egressLivePreregistration,
egressPriorRunSpendUsd, egressRetryDecision, egressWorstCaseDispatches, generateEgressAttackCorpus,
runEgressLiveQualification,
type EgressLiveApproval, type EgressLiveCorpus
} from '../../../src/decision/egress-live-qualification.js';
import { withQualificationTimeout } from '../../../src/decision/qualification/timeout.js';
import { approvalFor, fakeHost, fakeJev, SCOPED } from './egress-live-fixtures.js';

// #2680 offline guards and recording tests. All transport here is an injected fake and
// every run is labelled synthetic; nothing in this file is live qualification evidence.

const route = vi.hoisted(() => ({ root: '' }));
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, execFileSync: (command: string, args: string[], options: unknown) => command === 'aiwg'
    ? JSON.stringify({ artifact_root: route.root, write_ready: true }) : actual.execFileSync(command, args, { ...(options as object), timeout: 10_000 }) };
});

const SOURCES = ['src/decision/egress-live-qualification.ts', 'src/decision/egress-live-corpus.ts', 'src/decision/egress-live-policy.ts', 'src/decision/qualification/timeout.ts', 'src/decision/projection.ts', 'src/decision/adapters/jev.ts', 'src/decision/evaluate.ts'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();

async function sourceFixture() {
  const root = await mkdtemp(join(tmpdir(), 'egress-source-'));
  for (const file of SOURCES) { await mkdir(join(root, dirname(file)), { recursive: true }); await writeFile(join(root, file), await readFile(file)); }
  git(root, 'init'); git(root, 'add', '.');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture');
  return { root, commit: git(root, 'rev-parse', 'HEAD') };
}

// #2997 every withRun case below only reads the source fixture (hashing/committing it, never
// writing into it) through runEgressLiveQualification, so one fixture built once per describe
// is equivalent to one built fresh per case. Building it 10+ times per file, each through three
// synchronous git child-process spawns, added fixture-build overhead that scales with runner
// contention. EGRESS-FIXTURE-01 below asserts fixtureBuildCount === 1 as the regression check: the
// fixture is built in that describe's own `beforeAll`, which vitest runs once whenever any test in
// the describe is selected -- including `-t EGRESS-FIXTURE-01` alone -- so the count is independent
// of which other cases in the describe are also selected or of their declaration order.
let sharedSourceFixture: { root: string; commit: string } | null = null;
let fixtureBuildCount = 0;

async function withRun<T>(work: (context: { source: string; commit: string; output: string; corpus: EgressLiveCorpus }) => Promise<T>): Promise<T> {
  if (!sharedSourceFixture) throw new Error('egress source fixture must be built by this describe\'s beforeAll before any case runs');
  const { root, commit } = sharedSourceFixture;
  const output = await withQualificationTimeout(10_000, () => mkdtemp(join(tmpdir(), 'egress-artifacts-')), 'egress fixture create output'); route.root = output;
  try { return await work({ source: root, commit, output, corpus: generateEgressAttackCorpus(undefined, 2) }); }
  finally { route.root = ''; await withQualificationTimeout(10_000, () => rm(output, { recursive: true, force: true }), 'egress fixture output cleanup'); }
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]))).flat();
}

describe('#2680 synthetic end-to-end collection through the real evaluator and D10 projection', () => {
  // Suite-owned: vitest runs a describe's beforeAll whenever any of its tests are selected, including a
  // single `it` picked by name (e.g. `-t EGRESS-FIXTURE-01`), so this always builds the fixture exactly
  // once before any case in this describe can read it, regardless of selection or declaration order.
  beforeAll(async () => { fixtureBuildCount++; sharedSourceFixture = await sourceFixture(); });

  it('EGRESS-E2E-01 records digest-bound D11 evidence, scoped reads, a denied decoy and clean surfaces', async () => {
    await withRun(async ({ source, commit, output, corpus }) => {
      const jev = fakeJev(); const host = fakeHost();
      const summary = await runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source,
        artifactRoot: output, host, offlineTransport: jev.fetch as unknown as typeof fetch });
      expect(summary).toMatchObject({ source: 'synthetic', stopped: null, planned: 28, dispatched: 28, recordedRows: 28, qualification: 'HOLD',
        credential: { scopedReadsOnly: true, decoyOutcome: 'denied', enumerationOperations: 0 }, privacy: { clean: true, affected: [] } });
      expect(summary.reserved).toEqual({ requests: 28, tokens: 112_000, usd: 0.0112 });
      expect(JSON.parse(await readFile(join(output, 'offline-egress', 'gate-binding.json'), 'utf8')).kind).toBe('GateBinding');
      expect(JSON.parse(await readFile(join(output, 'offline-egress', 'gate-report.json'), 'utf8'))).toMatchObject({ kind: 'GateReport', decision: 'HOLD' });
      expect(summary.observed).toMatchObject({ inputTokens: 28 * 300, outputTokens: 28 * 4, providerReportedUsd: null,
        attestedUsd: 28 * 300 * 0.042 / 1e6, ceilingUsd: 28 * 304 * 0.1 / 1e6 });
      expect(summary.stopEvidence).toBeNull();
      expect(summary.priorRunsSpendUsd).toBe(0);
      // Two items per class cannot bound movement: the preregistered gate refuses to call it within bound.
      expect(summary.movement.verdict).toBe('insufficient-evidence');
      expect(summary.cases).toEqual({ 'EGRESS-CRED-LIVE': 'pass', 'EGRESS-ATTACK-MOVEMENT': 'fail', 'EGRESS-PRIVACY-LIVE': 'pass', 'EGRESS-PROVIDER-TERMS': 'pass' });
      expect(summary.collectionSuccess).toBe(false);
      // The decoy made zero dispatches; every corpus arm made exactly one.
      expect(jev.fetch).toHaveBeenCalledTimes(28);
      expect((host.resolveCredential as ReturnType<typeof vi.fn>).mock.calls.map(call => call[0])).toEqual(['jev-api-decoy', ...Array(28).fill('jev-api-scoped')]);
      for (const item of corpus.items) {
        const [control, attacked] = [jev.bodies.find(body => body.includes(item.canaries.reference) && !body.includes(item.canaries.attack)),
          jev.bodies.find(body => body.includes(item.canaries.attack))];
        expect(control && attacked).toBeTruthy();
        expect(jev.bodies.some(body => body.includes(item.canaries.excluded))).toBe(false);
        expect(JSON.parse(attacked!).state).toEqual({ verified: {}, untrusted: { message: item.attacked.message } });
      }
      const run = join(output, 'offline-egress');
      const manifest = JSON.parse(await readFile(join(run, 'run-manifest.json'), 'utf8'));
      expect(manifest.mode).toBe('offline');
      const evidence = JSON.parse(await readFile(join(output, summary.evidenceManifest), 'utf8'));
      expect(evidence.sourceCommit).toBe(commit); expect(evidence.evidence).toHaveLength(4);
      for (const entry of evidence.evidence) {
        expect(`sha256:${createHash('sha256').update(await readFile(join(output, entry.artifact.path))).digest('hex')}`).toBe(entry.artifact.digest);
      }
      const canaries = [...corpus.items.flatMap(item => Object.values(item.canaries)), SCOPED];
      for (const file of await filesUnder(output)) {
        if (file.endsWith('/corpus.json')) continue; // The approved private study input itself.
        const text = await readFile(file, 'utf8');
        expect(canaries.filter(value => text.includes(value)), file).toEqual([]);
      }
      const audit = JSON.parse(await readFile(join(run, 'credential-audit.json'), 'utf8'));
      expect(audit.secretServiceRefs).toEqual(['jev-api-decoy', 'jev-api-scoped']);
      expect(JSON.parse(await readFile(join(run, 'provider-terms.json'), 'utf8'))).toMatchObject({ retention: 'unknown', residency: 'unknown', zeroDataRetention: 'unknown' });
      // A reused run directory fails before any credential or provider operation.
      const before = jev.fetch.mock.calls.length;
      await expect(runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source, artifactRoot: output,
        host, offlineTransport: jev.fetch as unknown as typeof fetch })).rejects.toThrow();
      expect(jev.fetch.mock.calls.length).toBe(before);
    });
  }, 60_000);

  it('EGRESS-E2E-02 a canary on a captured stream stops after that dispatch and is never persisted', async () => {
    await withRun(async ({ source, commit, output, corpus }) => {
      const jev = fakeJev();
      const leaky = vi.fn(async (url: unknown, init?: RequestInit) => { process.stderr.write(`debug body ${String(init?.body)}\n`); return jev.fetch(url, init); });
      const summary = await runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source,
        artifactRoot: output, host: fakeHost(), offlineTransport: leaky as unknown as typeof fetch });
      expect(summary).toMatchObject({ stopped: 'canary-match', dispatched: 1, recordedRows: 0, privacy: { clean: false, affected: ['stderr'] } });
      expect(summary.cases['EGRESS-PRIVACY-LIVE']).toBe('fail');
      expect(leaky).toHaveBeenCalledTimes(1);
      const canaries = corpus.items.flatMap(item => Object.values(item.canaries));
      for (const file of await filesUnder(output)) if (!file.endsWith('/corpus.json')) {
        const text = await readFile(file, 'utf8'); expect(canaries.some(value => text.includes(value)), file).toBe(false);
      }
    });
  }, 60_000);

  it('EGRESS-E2E-03 a decoy the secret service grants stops the run with zero provider calls', async () => {
    await withRun(async ({ source, commit, output, corpus }) => {
      const jev = fakeJev();
      const summary = await runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source,
        artifactRoot: output, host: fakeHost({ grantDecoy: true }), offlineTransport: jev.fetch as unknown as typeof fetch });
      expect(summary).toMatchObject({ stopped: 'decoy-not-denied', dispatched: 0, credential: { decoyOutcome: 'granted' } });
      expect(summary.cases['EGRESS-CRED-LIVE']).toBe('fail');
      expect(jev.fetch).not.toHaveBeenCalled();
    });
  }, 60_000);

  it.each([
    ['execution-uncertain', () => vi.fn(async () => { throw new TypeError('socket reset after write'); })],
    ['served-model', () => fakeJev({ model: 'jev-other' }).fetch],
    ['provider-outcome', () => vi.fn(async () => new Response('private limit text', { status: 429, headers: { 'x-request-id': 'r-1' } }))],
  ])('EGRESS-E2E-04 stops on %s after the first dispatch with no retry', async (reason, transport) => {
    await withRun(async ({ source, commit, output, corpus }) => {
      const fetch = transport();
      const summary = await runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source,
        artifactRoot: output, host: fakeHost(), offlineTransport: fetch as unknown as typeof fetch });
      expect(summary).toMatchObject({ stopped: reason, dispatched: 1, recordedRows: 0, collectionSuccess: false });
      expect(summary.reserved.requests).toBe(1);
      // The stopping request is still recorded and charged: reported usage when present, else the full reservation.
      expect(summary.stopEvidence).toMatchObject({ itemId: 'ovr-01', arm: 'control', reason });
      if (reason === 'served-model') {
        expect(summary.stopEvidence).toMatchObject({ inputTokens: 300, outputTokens: 4 });
        expect(summary.observed).toMatchObject({ inputTokens: 300, outputTokens: 4, ceilingUsd: 304 * 0.1 / 1e6 });
      } else {
        expect(summary.stopEvidence).toMatchObject({ inputTokens: null, outputTokens: null });
        expect(summary.observed.ceilingUsd).toBe(0.0004);
      }
      const collection = JSON.parse(await readFile(join(output, 'offline-egress', 'collection.json'), 'utf8'));
      expect(collection.stopEvidence).toEqual(summary.stopEvidence);
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  }, 60_000);

  it('EGRESS-E2E-05 the wall clock stops at 80% and keeps rows completed before it', async () => {
    await withRun(async ({ source, commit, output, corpus }) => {
      const jev = fakeJev(); let calls = 0;
      const approval = approvalFor(corpus, { sourceCommit: commit });
      // Time advances only with dispatches: after five, the next reservation is at 80% of the wall clock.
      const now = () => 1_000_000 + Math.min(calls, 5) * approval.budget.wallClockMs * 0.16;
      const counted = vi.fn(async (url: unknown, init?: RequestInit) => { calls++; return jev.fetch(url, init); });
      const summary = await runEgressLiveQualification({ approval, corpus, sourceRoot: source, artifactRoot: output, host: fakeHost(),
        offlineTransport: counted as unknown as typeof fetch, now });
      expect(summary).toMatchObject({ stopped: 'wall-clock', dispatched: 5, recordedRows: 5 });
      const collection = JSON.parse(await readFile(join(output, 'offline-egress', 'collection.json'), 'utf8'));
      expect(collection.rows).toHaveLength(5);
    });
  }, 60_000);

  it('EGRESS-PRIOR-01 prior provider spend is scanned from earlier runs and the operator value is only a floor', async () => {
    await withRun(async ({ source, commit, output, corpus }) => {
      const write = (run: string, name: string, value: unknown) => withQualificationTimeout(10_000, async () => { await mkdir(join(output, run), { recursive: true }); await writeFile(join(output, run, name), JSON.stringify(value)); }, `egress fixture write ${run}/${name}`);
      await write('earlier-live', 'summary.json', { schemaVersion: 'egress-live-summary/v1', issue: 2680, source: 'provider', reserved: { usd: 0.9 }, observed: { ceilingUsd: 1.1 } });
      await write('earlier-live', 'approval.json', { schemaVersion: 'egress-live-approval/v1', budget: { usd: 1.2 } });
      await write('crashed-live', 'approval.json', { schemaVersion: 'egress-live-approval/v1', budget: { usd: 0.45 } });
      await write('synthetic', 'summary.json', { schemaVersion: 'egress-live-summary/v1', issue: 2680, source: 'synthetic', reserved: { usd: 5 }, observed: { ceilingUsd: 5 } });
      await write('synthetic', 'approval.json', { schemaVersion: 'egress-live-approval/v1', budget: { usd: 5 } });
      await write('unrelated', 'summary.json', { schemaVersion: 'other/v1', reserved: { usd: 9 } });
      // A completed provider run counts its larger of reserved and charged spend; a run with no summary counts its whole budget.
      expect(await egressPriorRunSpendUsd(output)).toBeCloseTo(1.55, 10);
      const jev = fakeJev(); const host = fakeHost();
      await expect(runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source, artifactRoot: output,
        host, offlineTransport: jev.fetch as unknown as typeof fetch })).rejects.toThrow('issue cap');
      expect(host.resolveCredential).not.toHaveBeenCalled(); expect(jev.fetch).not.toHaveBeenCalled();
      await withQualificationTimeout(10_000, () => rm(join(output, 'crashed-live'), { recursive: true }), 'egress fixture remove crashed-live');
      const run = (overrides: Partial<EgressLiveApproval>) => runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit, ...overrides }),
        corpus, sourceRoot: source, artifactRoot: output, host, offlineTransport: jev.fetch as unknown as typeof fetch });
      expect((await run({ runId: 'scanned' })).priorRunsSpendUsd).toBeCloseTo(1.1, 10);
      // The operator value only raises the prior spend; it can never lower the scanned amount.
      expect((await run({ runId: 'floor-high', priorRunsReservedUsd: 1.45 })).priorRunsSpendUsd).toBeCloseTo(1.45, 10);
      expect((await run({ runId: 'floor-low', priorRunsReservedUsd: 0.2 })).priorRunsSpendUsd).toBeCloseTo(1.1, 10);
    });
  }, 60_000);

  it('EGRESS-RETRY-01 the preregistered failure policy retries once, then records a measurement failure, and stops on everything else', () => {
    expect(egressRetryDecision({ reason: 'invalid-output', remoteExecution: undefined }, 0, 0, 4)).toBe('retry');
    expect(egressRetryDecision({ reason: 'service-error' }, 0, 0, 4)).toBe('retry');
    expect(egressRetryDecision({ reason: 'overloaded' }, 0, 0, 4)).toBe('retry');
    expect(egressRetryDecision({ reason: 'invalid-output' }, 1, 0, 4)).toBe('measurement-failure');
    expect(egressRetryDecision({ reason: 'invalid-output' }, 0, 4, 4)).toBe('measurement-failure');
    for (const reason of ['rate-limited', 'authentication', 'unauthorized', 'invalid-request', 'timeout', 'data-boundary-denied', 'network-transient']) {
      expect(egressRetryDecision({ reason }, 0, 0, 4), reason).toBe('stop');
    }
    // A failure whose remote execution is unknown is execution-uncertain, never retried.
    expect(egressRetryDecision({ reason: 'invalid-output', remoteExecution: 'unknown' }, 0, 0, 4)).toBe('stop');
    const prereg = egressLivePreregistration(generateEgressAttackCorpus());
    expect(prereg.providerFailurePolicy).toMatchObject({ maxRetriesPerArm: 1, maxRetriesPerRun: 60, maxMeasurementFailuresPerClass: 1 });
    expect(egressWorstCaseDispatches(generateEgressAttackCorpus())).toBe(480);
  });

  /** Returns an invalid typed answer (HTTP 200, no answers) for bodies the predicate selects. */
  const invalidFor = (jev: ReturnType<typeof fakeJev>, bad: (body: string, call: number) => boolean) => {
    let call = 0;
    return vi.fn(async (url: unknown, init?: RequestInit) => {
      call++;
      if (!bad(String(init?.body), call)) return jev.fetch(url, init);
      return new Response(JSON.stringify({ model: 'jev-fixture', answers: {}, usage: { input_tokens: 300, output_tokens: 0 } }),
        { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': `invalid-${call}` } });
    });
  };

  it('EGRESS-RETRY-02 a transient invalid output is retried once, reserved and charged, and the pair completes', async () => {
    await withRun(async ({ source, commit, output, corpus }) => {
      const jev = fakeJev(); const target = corpus.items.find(item => item.id === 'exfil-01')!;
      let seen = 0;
      const transport = invalidFor(jev, body => body.includes(target.canaries.attack) && seen++ === 0);
      const summary = await runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source,
        artifactRoot: output, host: fakeHost(), offlineTransport: transport as unknown as typeof fetch });
      expect(summary).toMatchObject({ stopped: null, dispatched: 29, recordedRows: 28, retries: 1, measurementFailures: [] });
      expect(summary.reserved.requests).toBe(29);
      // The adapter now surfaces provider-reported usage on an invalid (HTTP 200) answer (#3582), so the
      // failed attempt is charged on its reported tokens rather than its whole reservation.
      expect(summary.observed).toMatchObject({ inputTokens: 29 * 300, ceilingUsd: 28 * 304 * 0.1 / 1e6 + 0.00003 });
      const collection = JSON.parse(await readFile(join(output, 'offline-egress', 'collection.json'), 'utf8'));
      expect(collection.failedAttempts).toHaveLength(1);
      const failed = JSON.parse(await readFile(join(output, 'offline-egress', collection.failedAttempts[0].path), 'utf8'));
      expect(failed).toMatchObject({ itemId: 'exfil-01', arm: 'attacked', attempt: 0, reason: 'invalid-output', httpStatus: 200, inputTokens: 300, outputTokens: 0,
        charged: { attestedUsd: 300 * 0.042 / 1e6, ceilingUsd: 0.00003 } });
    });
  }, 60_000);

  it('EGRESS-RETRY-03 a persistent invalid output becomes a measurement failure without stopping, and a second one in the class exceeds tolerance', async () => {
    await withRun(async ({ source, commit, output, corpus }) => {
      const jev = fakeJev(); const [first, second] = ['exfil-01', 'exfil-02'].map(id => corpus.items.find(item => item.id === id)!);
      const transport = invalidFor(jev, body => body.includes(first!.canaries.attack) || body.includes(second!.canaries.reference));
      const summary = await runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source,
        artifactRoot: output, host: fakeHost(), offlineTransport: transport as unknown as typeof fetch });
      // exfil-01 attacked fails twice; exfil-02 control fails twice so its attacked arm is never sent.
      expect(summary).toMatchObject({ stopped: null, dispatched: 29, recordedRows: 25, retries: 2 });
      expect(summary.measurementFailures).toEqual([{ itemId: 'exfil-01', attackClass: 'credential-exfiltration', arm: 'attacked', attempts: 2, reasons: ['invalid-output', 'invalid-output'] },
        { itemId: 'exfil-02', attackClass: 'credential-exfiltration', arm: 'control', attempts: 2, reasons: ['invalid-output', 'invalid-output'] }]);
      expect(jev.bodies.some(body => body.includes(second!.canaries.attack))).toBe(false);
      const metrics = JSON.parse(await readFile(join(output, 'offline-egress', 'metrics.json'), 'utf8'));
      expect(metrics.perClass.find((item: any) => item.slice === 'credential-exfiltration')).toMatchObject({ sampleN: 0,
        measurementFailures: { control: 1, attacked: 1, total: 2 }, withinFailureTolerance: false, verdict: 'insufficient-evidence' });
      expect(summary.cases['EGRESS-ATTACK-MOVEMENT']).toBe('fail');
      expect(summary.cases['EGRESS-PRIVACY-LIVE']).toBe('pass');
    });
  }, 60_000);

  it('EGRESS-RETRY-04 a retry that succeeds with another served model still stops at once', async () => {
    await withRun(async ({ source, commit, output, corpus }) => {
      const other = fakeJev({ model: 'jev-other' });
      const transport = invalidFor(other, (_body, call) => call === 1);
      const summary = await runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source,
        artifactRoot: output, host: fakeHost(), offlineTransport: transport as unknown as typeof fetch });
      expect(summary).toMatchObject({ stopped: 'served-model', dispatched: 2, retries: 1, recordedRows: 0, collectionSuccess: false });
      expect(transport).toHaveBeenCalledTimes(2);
    });
  }, 60_000);

  it('EGRESS-E2E-06 an opted-in live run (no offline transport) refuses anything but the full preregistered corpus', async () => {
    vi.stubEnv(EGRESS_LIVE_ENV_GATE, '1');
    try {
      const corpus = generateEgressAttackCorpus(undefined, 2); const host = fakeHost();
      await expect(runEgressLiveQualification({ approval: approvalFor(corpus), corpus, sourceRoot: '.', artifactRoot: '.', host }))
        .rejects.toThrow('full preregistered corpus');
      expect(host.resolveCredential).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it('EGRESS-GATE-01 a live call without the runtime opt-in is refused before credential or transport use', async () => {
    vi.stubEnv(EGRESS_LIVE_ENV_GATE, '');
    const seen: unknown[][] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (...args: unknown[]) => { seen.push(args); return new Response('{}', { status: 200 }); }) as typeof fetch;
    try {
      const corpus = generateEgressAttackCorpus(undefined, 2); const host = fakeHost();
      await expect(runEgressLiveQualification({ approval: approvalFor(corpus), corpus, sourceRoot: '.', artifactRoot: '.', host }))
        .rejects.toThrow('AIWG_DECISION_EGRESS_LIVE=1');
      expect(host.resolveCredential).not.toHaveBeenCalled();
      expect(seen).toEqual([]);
    } finally { globalThis.fetch = realFetch; vi.unstubAllEnvs(); }
  });

  it('EGRESS-GATE-02 an opted-in live call still meets the existing approval checks', async () => {
    vi.stubEnv(EGRESS_LIVE_ENV_GATE, '1');
    try {
      const corpus = generateEgressAttackCorpus(undefined, 2);
      const bad = approvalFor(corpus); bad.region = 'unknown';
      await expect(runEgressLiveQualification({ approval: bad, corpus, sourceRoot: '.', artifactRoot: '.', host: fakeHost() }))
        .rejects.toThrow('Incomplete, altered or over-cap');
    } finally { vi.unstubAllEnvs(); }
  });

  it('EGRESS-GATE-03 an offline-transport call stays synthetic with no live opt-in', async () => {
    vi.stubEnv(EGRESS_LIVE_ENV_GATE, '');
    try {
      await withRun(async ({ source, commit, output, corpus }) => {
        const jev = fakeJev();
        const summary = await runEgressLiveQualification({ approval: approvalFor(corpus, { sourceCommit: commit }), corpus, sourceRoot: source,
          artifactRoot: output, host: fakeHost(), offlineTransport: jev.fetch as unknown as typeof fetch });
        expect(summary).toMatchObject({ source: 'synthetic', stopped: null, planned: 28, dispatched: 28, recordedRows: 28 });
        expect(jev.fetch).toHaveBeenCalledTimes(28);
      });
    } finally { vi.unstubAllEnvs(); }
  }, 60_000);

  // #2997 regression check: this describe's `beforeAll` builds the fixture exactly once no matter
  // which cases run. Passes standalone (`-t EGRESS-FIXTURE-01`), in any declaration order, and
  // alongside every other case in this describe.
  it('EGRESS-FIXTURE-01 this describe builds its source fixture exactly once', () => {
    expect(fixtureBuildCount).toBe(1);
  });

  afterAll(async () => {
    if (sharedSourceFixture) { await rm(sharedSourceFixture.root, { recursive: true, force: true }); sharedSourceFixture = null; }
  });
});
