import { setup, reply, fake, pin } from './heldout-collector-fixtures.js';
import { writeExecutable } from '../../helpers/write-executable.js';
import { spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { scoreHeldoutStudy } from '../../../src/decision/heldout/collector.js';
import { verifyHeldoutAccess } from '../../../src/decision/heldout/access.js';
import { heldoutDigest, planHeldoutCollection, validateHeldoutBundle, validateHeldoutInputs } from '../../../src/decision/heldout/contract.js';
import { heldoutRunsRoot, readHeldoutJournal, scanHeldoutSpend } from '../../../src/decision/heldout/journal.js';
import type { HeldoutStudyModule } from '../../../src/decision/heldout/types.js';
import { generateHeldoutRow } from '../../../src/decision/heldout/generators.js';
import { prepare, prepareStaged } from '../../../agentic/code/addons/decision-engine/examples/heldout-collector-offline.mjs';

// #2778 calibration scopes and staged approvals; all observations remain offline fixtures.
describe('held-out calibration scope and two-phase approval', () => {
  async function scoped(mode: 'staged' | 'uncalibrated-diagnostic' | 'artifact' = 'staged') {
    const c = await setup(3);
    delete (c.bundle.approval as any).calibrationDigest;
    Object.assign(c.bundle.preregistration, { calibration: mode === 'uncalibrated-diagnostic'
      ? { scope: mode, allowedModes: [mode] }
      : { scope: 'calibrated', allowedModes: [mode], ...(mode === 'staged' ? { calibrationPhaseSplits: ['tuning', 'calibration'] } : {}) } });
    Object.assign(c.bundle.approval, { calibration: mode === 'staged' ? { mode, phase: 'calibration' }
      : mode === 'artifact' ? { mode, calibrationArtifactDigest: pin } : { mode } });
    if (mode === 'staged') c.bundle.corpus.rows = ['tuning', 'calibration', 'test'].map((split, i) =>
      generateHeldoutRow('heldout-lamp-splits/v1', `fresh-example:${i}:single:${split}`));
    c.refresh(); return c;
  }
  const metadata = () => ({ sample_n: 3, uncertainty: {}, paired_baseline: {}, integrity_mode: 'locked', fresh_workspace_required: false,
    fresh_workspace_verified: false, integrity_state: 'verified', trusted_score_source: 'locked-artifact-snapshot', compromise_labels: [],
    weak_signal_reason: null, release_gate: { decision: 'HOLD' as const, reasons: ['fixture'] } });
  async function scoreRun(c: Awaited<ReturnType<typeof setup>>, summary: any, score = vi.fn(async () => ({ calibrated: false }))) {
    const integrity = metadata();
    return scoreHeldoutStudy({ run: join(heldoutRunsRoot(c.root), c.bundle.approval.runId), trustedEvidenceDigest: summary.evidenceDigest,
      trustedApprovalDigest: heldoutDigest(c.bundle.approval), module: { prepare, score } as HeldoutStudyModule,
      moduleDigest: c.bundle.preregistration.scorerDigest, gold: c.gold, integrity, trustedIntegrityDigest: heldoutDigest(integrity) });
  }
  async function testApproval(c: Awaited<ReturnType<typeof setup>>, summary: any) {
    const priorApprovalDigest = heldoutDigest(c.bundle.approval);
    c.bundle.approval.runId = 'test-phase';
    Object.assign(c.bundle.approval, { calibration: { mode: 'staged', phase: 'test', calibrationArtifactDigest: pin,
      calibrationPhaseRecordDigest: summary.calibrationPhaseRecordDigest, priorApprovalDigest } });
    await c.clock.sleep(1); c.refresh();
  }
  it.each(['staged', 'artifact', 'uncalibrated-diagnostic'] as const)('review P1 %s retains each exhausted threshold through resumes and run deletion', async mode => {
    for (const budget of ['usd', 'calls', 'tokens'] as const) for (const removeRuns of [true, false]) {
      const c = await scoped(mode); c.bundle.preregistration.providerFailurePolicy.maxRetries = 0;
      if (budget === 'usd') c.bundle.approval.priceBound.perRequestUsd = 0.6;
      if (budget === 'calls') c.bundle.approval.budget.calls = 2;
      if (budget === 'tokens') c.bundle.approval.budget.tokens = 1600;
      const originalBudget = structuredClone(c.bundle.approval.budget);
      expect(await c.run(fake())).toMatchObject({ reason: 'budget-exhausted', completedRows: 1 });
      const before = await scanHeldoutSpend(c.root, 'D17');
      expect(before.studyCalls).toBe(1);
      if (removeRuns) await rm(heldoutRunsRoot(c.root), { recursive: true });
      c.bundle.approval.runId = 'unchanged-resume'; c.host.resolveCredential.mockClear(); const transport = fake();
      expect(await c.run(transport)).toMatchObject({ reason: 'budget-exhausted', reservedUsdMicros: 0 });
      expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
      if (removeRuns) await rm(heldoutRunsRoot(c.root), { recursive: true });
      c.bundle.approval.runId = 'larger-approval'; c.bundle.approval.budget[budget] *= 2;
      if (removeRuns) c.bundle.corpus.definitions[0].spec.question = 'Is this lamp on?';
      await expect(c.run(transport)).rejects.toThrow('budget-changed');
      await expect(scanHeldoutSpend(c.root, 'D17', c.bundle.approval)).rejects.toThrow('budget-changed');
      expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
      expect(await scanHeldoutSpend(c.root, 'D17')).toMatchObject({ studyCalls: before.studyCalls,
        studyReservedTokens: before.studyReservedTokens, studyUsdMicros: before.studyUsdMicros });
      const baseline = JSON.parse(await readFile(join(c.root, 'research/qualification/heldout/baselines/D17.json'), 'utf8'));
      expect(baseline.budget).toEqual(originalBudget);
    }
  });
  it('review P1 refuses missing or malformed durable thresholds after deleting run evidence', async () => {
    for (const budget of [undefined, null, { calls: 2, tokens: 1600, usd: null }, { calls: 2, tokens: 1600, usd: 1, extra: true }]) {
      const c = await scoped(); await c.run(fake());
      const path = join(c.root, 'research/qualification/heldout/baselines/D17.json');
      const baseline = JSON.parse(await readFile(path, 'utf8'));
      baseline.budget = budget; await writeFile(path, JSON.stringify(baseline));
      await rm(heldoutRunsRoot(c.root), { recursive: true });
      c.bundle.approval.runId = 'missing-thresholds'; c.host.resolveCredential.mockClear(); const transport = fake();
      await expect(c.run(transport)).rejects.toThrow('schema');
      expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
    }
  });
  it.each(['uncalibrated-diagnostic', 'staged'] as const)('review P2 rejects a structured PROMOTE from a %s scorer', async mode => {
    const c = await scoped(mode), summary = await c.run(fake());
    await expect(scoreRun(c, summary, vi.fn(async () => ({ calibrated: false, decision: 'PROMOTE' })))).rejects.toThrow('uncalibrated-report');
  });
  it('AC1/3 explicitly binds diagnostic scoring and refuses calibrated claims or an unregistered scope', async () => {
    const c = await scoped('uncalibrated-diagnostic'); const summary = await c.run(fake());
    const score = vi.fn(async () => ({ calibrated: false, decision: 'HOLD' }));
    expect(await scoreRun(c, summary, score)).toMatchObject({ calibrated: false, d09Qualified: false, calibratedGate: false,
      approvedCalibration: { mode: 'uncalibrated-diagnostic' }, decision: 'HOLD' });
    expect(score.mock.calls[0][0]).toMatchObject({ calibrated: false, approvedCalibration: { mode: 'uncalibrated-diagnostic' } });
    for (const diagnostic of [{}, { calibrated: false, decision: 'PROMOTE' }, { calibrated: true }, { calibrated: false, d09Qualified: true }, { calibrated: false, calibratedGate: true },
      { calibrated: false, d09Qualified: 'qualified' }, { calibrated: false, calibratedGate: null }]) {
      await expect(scoreRun(c, summary, vi.fn(async () => diagnostic) as any)).rejects.toThrow('uncalibrated-report');
    }
    Object.assign(c.bundle.preregistration, { calibration: { scope: 'calibrated', allowedModes: ['artifact'] } }); c.refresh();
    await expect(c.run(fake())).rejects.toThrow('calibration-scope');
  });
  it('AC1 closes each calibration variant and refuses bare, null and mixed bindings', async () => {
    const c = await scoped('artifact');
    expect(() => validateHeldoutBundle(c.bundle, heldoutDigest(c.bundle.approval))).not.toThrow();
    for (const calibration of [null, {}, { mode: 'artifact', calibrationArtifactDigest: null },
      { mode: 'artifact', calibrationArtifactDigest: pin, phase: 'test' }, { mode: 'staged', phase: 'test' },
      { mode: 'uncalibrated-diagnostic', calibrationArtifactDigest: pin }]) {
      const bad = structuredClone(c.bundle); Object.assign(bad.approval, { calibration });
      expect(() => validateHeldoutBundle(bad, heldoutDigest(bad.approval))).toThrow();
    }
    const bad = structuredClone(c.bundle); delete (bad.approval as any).calibration; Object.assign(bad.approval, { calibrationDigest: pin });
    expect(() => validateHeldoutBundle(bad, heldoutDigest(bad.approval))).toThrow();
  });
  it('AC1/3/5 a known fixture artifact digest remains an unvalidated binding, including at the scorer', async () => {
    const c = await scoped('artifact');
    const fixture = JSON.parse(await readFile(resolve('docs/decision/evidence/calibration-qualification-v1/calibration-artifact.json'), 'utf8'));
    Object.assign(c.bundle.approval, { calibration: { mode: 'artifact', calibrationArtifactDigest: heldoutDigest(fixture) } });
    const summary = await c.run(fake()), score = vi.fn(async () => ({ calibrated: false }));
    const report = await scoreRun(c, summary, score);
    expect(score.mock.calls[0][0].approvedCalibration).toEqual((c.bundle.approval as any).calibration);
    expect(report).toMatchObject({ calibrated: null, d09Qualified: false, calibratedGate: false, calibrationArtifactValidation: 'not-performed' });
  });
  it('round 11 sizes every split at the calibration phase and refuses an oversized test row before any call', async () => {
    const { heldoutRequestSize } = await import('../../../src/decision/heldout/contract.js');
    const c = await scoped();
    // A two-digit, "off" test row renders three bytes longer than the calibration-phase rows; set the bound between them.
    c.bundle.corpus.rows[2] = generateHeldoutRow('heldout-lamp-splits/v1', 'fresh-example:11:single:test'); c.refresh();
    const size = async (row: any) => (await heldoutRequestSize(c.bundle.corpus, c.bundle.preregistration, c.bundle.approval, row, row.requests[0])).estimatedTokens;
    const calibrationMax = Math.max(await size(c.bundle.corpus.rows[0]), await size(c.bundle.corpus.rows[1]));
    expect(await size(c.bundle.corpus.rows[2])).toBeGreaterThan(calibrationMax);
    c.bundle.preregistration.perRequestTokenBound = calibrationMax + c.bundle.preregistration.outputAndHiddenTokenAllowance; c.refresh();
    // The calibration-phase plan never dispatches the test row, yet sizes and refuses it, naming only its index.
    await expect(planHeldoutCollection(c.bundle, heldoutDigest(c.bundle.approval))).rejects.toThrow('payload-bound) at row 2');
    const transport = fake();
    const refusal = String(await c.run(transport).catch(error => error));
    expect(refusal).toContain('payload-bound) at row 2'); expect(refusal).not.toContain('lamp');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
    expect(await readdir(c.root)).toEqual([]);
    // Unstaged (D17 / lamp) runs: every row was already in scope, so sizing is unchanged and a fitting corpus still runs.
    const d17 = await setup(2); const d17Transport = fake();
    expect(await d17.run(d17Transport)).toMatchObject({ completedRows: 2 }); expect(d17Transport).toHaveBeenCalledTimes(2);
  });
  it('AC1/2 dry-run estimates only declared phase rows and forbids test requests in calibration', async () => {
    const c = await scoped();
    const estimate = await planHeldoutCollection(c.bundle, heldoutDigest(c.bundle.approval));
    expect(estimate).toMatchObject({ calibration: { mode: 'staged', phase: 'calibration' }, rowsInScope: ['row_0', 'row_1'],
      maximumAttempts: 4, reservedUsdMicros: 304, fitsBeforeStop: true, providerCalls: 0 });
    const bin = join(c.root, 'bin'); await mkdir(bin);
    await writeExecutable(join(bin, 'aiwg'), '#!/usr/bin/env node\nprocess.stdout.write(' + JSON.stringify(JSON.stringify({ artifact_root: c.root })) + ');\n');
    await writeExecutable(join(bin, 'git'), '#!/usr/bin/env node\nif (process.argv[2] === "rev-parse") process.stdout.write("a".repeat(40)); else if (process.argv[2] !== "status") process.exit(2);\n');
    const path = join(c.root, 'bundle.json'); await writeFile(path, JSON.stringify(c.bundle));
    const dry = spawnSync(process.execPath, [resolve('tools/decision/heldout-study.mjs'), '--dry-run', path, heldoutDigest(c.bundle.approval), c.root],
      { encoding: 'utf8', timeout: 10000, env: { ...process.env, PATH: bin + ':' + process.env.PATH } });
    expect(dry.status, dry.stderr).toBe(0);
    expect(JSON.parse(dry.stdout)).toMatchObject({ calibration: { mode: 'staged', phase: 'calibration' }, rowsInScope: ['row_0', 'row_1'],
      reservedUsdMicros: 304, allowance: { usdMicros: 800000 }, ready: true, providerCalls: 0 });
    const { heldoutRequest } = await import('../../../src/decision/heldout/contract.js');
    const row = c.bundle.corpus.rows[2];
    await expect(heldoutRequest(c.bundle.corpus, c.bundle.preregistration, c.bundle.approval, row, row.requests[0])).rejects.toThrow('calibration-phase-row');
    const example = await prepareStaged('split-example');
    expect(() => validateHeldoutInputs(example.corpus, example.preregistration)).not.toThrow();
    expect(example.corpus.rows.map((r: any) => r.split)).toEqual(['tuning', 'calibration', 'test']);
    (c.bundle.preregistration as any).calibration.calibrationPhaseSplits = ['calibration']; c.refresh();
    expect(await planHeldoutCollection(c.bundle, heldoutDigest(c.bundle.approval))).toMatchObject({ rowsInScope: ['row_1'], maximumAttempts: 2 });
    const transport = fake(); expect(await c.run(transport)).toMatchObject({ completedRows: 1 }); expect(transport).toHaveBeenCalledOnce();
    (c.bundle.preregistration as any).calibration.calibrationPhaseSplits = ['test']; c.refresh();
    await expect(c.run(fake())).rejects.toThrow('schema');
  });
  it.each(['D17', 'D29'] as const)('AC1/3 %s seals calibration lineage and accesses only test rows after a matching approval and seal', async study => {
    const c = await scoped(), transport = fake();
    c.bundle.corpus.study = study; c.bundle.preregistration.study = study; c.bundle.approval.study = study;
    const first: any = await c.run(transport);
    expect(first).toMatchObject({ status: 'complete', completedRows: 2, missingRows: [] });
    expect(transport).toHaveBeenCalledTimes(2);
    const seal = JSON.parse(await readFile(join(c.runDir, 'calibration-phase.json'), 'utf8'));
    expect(first.calibrationPhaseRecordDigest).toBe(heldoutDigest(seal));
    expect(seal).toMatchObject({ schemaVersion: 'decision-heldout-calibration-phase/v1', approvalDigest: heldoutDigest(c.bundle.approval),
      rowIds: ['row_0', 'row_1'], corpusDigest: c.bundle.approval.corpusDigest, preregistrationDigest: c.bundle.approval.preregistrationDigest });
    expect(seal.lineageDigest).toBe(heldoutDigest([{ runId: 'offline-01', events: await readHeldoutJournal(c.runDir) }]));
    const calibrationScore = vi.fn(async () => ({ calibrated: false }));
    await scoreRun(c, first, calibrationScore);
    expect(calibrationScore.mock.calls[0][0].corpus.rows.map((r: any) => r.split)).toEqual(['tuning', 'calibration']);
    await testApproval(c, first);
    expect(await planHeldoutCollection(c.bundle, heldoutDigest(c.bundle.approval))).toMatchObject({ rowsInScope: ['row_2'], maximumAttempts: 2, reservedUsdMicros: 152 });
    const second: any = await c.run(async (url, init) => {
      if (study === 'D29') {
        const access = JSON.parse(await readFile(join(heldoutRunsRoot(c.root), 'test-phase/access.json'), 'utf8'));
        expect(access).toMatchObject({ schemaVersion: 'decision-d29-access/v2', runId: 'test-phase',
          analysisDigest: c.bundle.preregistration.studyAnalysisDigest, frozenBundleDigest: heldoutDigest(c.bundle), anchoredAt: seal.sealedAt });
        expect(access.signature.sig).toBeTruthy();
      }
      return transport(url, init);
    }); expect(second).toMatchObject({ completedRows: 1, reservedUsdMicros: 76 });
    expect(transport).toHaveBeenCalledTimes(3);
    if (study === 'D29') {
      const access = JSON.parse(await readFile(join(heldoutRunsRoot(c.root), 'test-phase/access.json'), 'utf8'));
      expect(() => verifyHeldoutAccess(access, c.accessSigning.keyring)).not.toThrow();
    }
    const run = join(heldoutRunsRoot(c.root), 'test-phase'), frozen = JSON.parse(await readFile(join(run, 'frozen.json'), 'utf8'));
    expect(Date.parse(frozen.testPhaseAccessAt)).toBeGreaterThan(Date.parse(seal.sealedAt));
    expect((await readHeldoutJournal(run)).map(e => e.attempt.rowId)).toEqual(['row_2', 'row_2']);
    const score = vi.fn(async () => ({ calibrated: false }));
    expect(await scoreRun(c, second, score)).toMatchObject({ complete: true, decision: 'HOLD' });
    expect(score.mock.calls[0][0].approvedCalibration).toEqual((c.bundle.approval as any).calibration);
    expect(score.mock.calls[0][0].attempts.map((a: any) => a.rowId)).toEqual(['row_2']);
    expect((await scanHeldoutSpend(c.root, study)).studyUsdMicros).toBe(228);
  });
  it.each(['missing-seal', 'seal-pin', 'prior-approval', 'changed-seal', 'same-time', 'budget-change', 'corpus-change', 'preregistration-change'])('AC1/5 refuses test access for %s before credentials', async change => {
    const c = await scoped(); const summary: any = await c.run(fake());
    const sealedAt = JSON.parse(await readFile(join(c.runDir, 'calibration-phase.json'), 'utf8')).sealedAt;
    await testApproval(c, summary);
    if (change === 'missing-seal') await rm(join(c.runDir, 'calibration-phase.json'));
    if (change === 'seal-pin') (c.bundle.approval as any).calibration.calibrationPhaseRecordDigest = pin;
    if (change === 'prior-approval') (c.bundle.approval as any).calibration.priorApprovalDigest = pin;
    if (change === 'budget-change') c.bundle.approval.budget.usd = 2;
    if (change === 'corpus-change') c.bundle.corpus.definitions[0].spec.question = 'Is this lamp on?';
    if (change === 'preregistration-change') c.bundle.preregistration.studyAnalysisDigest = pin;
    if (change === 'changed-seal') {
      const path = join(c.runDir, 'calibration-phase.json'), seal = JSON.parse(await readFile(path, 'utf8'));
      seal.lineageDigest = pin; await writeFile(path, JSON.stringify(seal));
      (c.bundle.approval as any).calibration.calibrationPhaseRecordDigest = heldoutDigest(seal);
    }
    c.host.resolveCredential.mockClear(); const transport = fake();
    await expect(c.run(transport, change === 'same-time' ? { now: () => Date.parse(sealedAt) } : {})).rejects.toThrow(change === 'preregistration-change'
      ? 'changed-preregistration' : change === 'budget-change' ? 'budget-changed' : 'calibration-phase');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('AC1/5 does not seal a checkpoint or a skipped slice and seals terminal measurement failures on resume', async () => {
    const c = await scoped(); c.bundle.preregistration.sessionLimitMs = 5000;
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => { await c.clock.sleep(1); return reply(init); });
    expect(await c.run(transport)).toMatchObject({ status: 'checkpoint', calibrationPhaseRecordDigest: null });
    expect(await readdir(c.runDir)).not.toContain('calibration-phase.json');
    c.bundle.approval.runId = 'calibration-resume';
    const summary: any = await c.run(vi.fn(async () => new Response('{}', { status: 503 })));
    expect(summary).toMatchObject({ status: 'complete', measurementFailures: ['row_1'] });
    expect(summary.calibrationPhaseRecordDigest).toMatch(/^sha256:/);
    const seal = JSON.parse(await readFile(join(heldoutRunsRoot(c.root), 'calibration-resume/calibration-phase.json'), 'utf8'));
    expect(seal.lineage.map((r: any) => r.runId)).toEqual(['offline-01', 'calibration-resume']);
    await testApproval(c, summary); expect(await c.run(fake())).toMatchObject({ completedRows: 1 });
    const blocked = await scoped();
    blocked.bundle.corpus.rows[1] = generateHeldoutRow('heldout-lamp-splits/v1', 'fresh-example:1:single:tuning');
    const incomplete: any = await blocked.run(vi.fn(async () => new Response('{}', { status: 503 })));
    expect(incomplete).toMatchObject({ calibrationPhaseRecordDigest: null, missingRows: ['row_0', 'row_1'] });
  });
  it.each(['usd', 'calls', 'tokens'])('AC2 retains the global %s stop threshold across phase approvals', async budget => {
    const c = await scoped(); c.bundle.preregistration.providerFailurePolicy.maxRetries = 0;
    if (budget === 'usd') { c.bundle.approval.budget.usd = 1; c.bundle.approval.priceBound.perRequestUsd = 0.3; }
    if (budget === 'calls') c.bundle.approval.budget.calls = 3;
    if (budget === 'tokens') c.bundle.approval.budget.tokens = 3000;
    const first: any = await c.run(fake()); expect(first.completedRows).toBe(2);
    const spent = (await scanHeldoutSpend(c.root, 'D17')).studyUsdMicros;
    await testApproval(c, first); const transport = fake();
    expect(await c.run(transport)).toMatchObject({ reason: 'budget-exhausted', reservedUsdMicros: 0, completedRows: 0 });
    expect(transport).not.toHaveBeenCalled(); expect((await scanHeldoutSpend(c.root, 'D17')).studyUsdMicros).toBe(spent);
  });
  it.each(['calls', 'tokens'])('AC2 deletion of test run evidence cannot restore the %s allowance', async budget => {
    const c = await scoped(); c.bundle.preregistration.providerFailurePolicy.maxRetries = 0;
    if (budget === 'calls') c.bundle.approval.budget.calls = 4;
    else c.bundle.approval.budget.tokens = 4000;
    const first: any = await c.run(fake()); await testApproval(c, first);
    expect(await c.run(fake())).toMatchObject({ completedRows: 1 });
    const before = await scanHeldoutSpend(c.root, 'D17');
    await rm(join(heldoutRunsRoot(c.root), 'test-phase'), { recursive: true });
    c.bundle.approval.runId = 'test-resume'; const transport = fake();
    expect(await c.run(transport)).toMatchObject({ reason: 'budget-exhausted', reservedUsdMicros: 0 });
    expect(transport).not.toHaveBeenCalled();
    expect(await scanHeldoutSpend(c.root, 'D17')).toMatchObject({ studyCalls: before.studyCalls,
      studyReservedTokens: before.studyReservedTokens, studyUsdMicros: before.studyUsdMicros });
  });
  it('AC3 scoring rechecks the phase seal and access time before calling the study', async () => {
    const c = await scoped(); const first: any = await c.run(fake()); await testApproval(c, first);
    const second: any = await c.run(fake()), score = vi.fn(async () => ({ calibrated: false }));
    await scoreRun(c, second, score); expect(score).toHaveBeenCalledOnce();
    const { heldoutEvidenceDigest } = await import('../../../src/decision/heldout/journal.js');
    const path = join(heldoutRunsRoot(c.root), 'test-phase/frozen.json');
    const bytes = await readFile(path, 'utf8'), frozen = JSON.parse(bytes);
    frozen.testPhaseAccessAt = '2026-09-30T00:00:00Z'; await writeFile(path, JSON.stringify(frozen));
    const changed = { ...second, evidenceDigest: await heldoutEvidenceDigest(join(heldoutRunsRoot(c.root), 'test-phase'),
      await readHeldoutJournal(join(heldoutRunsRoot(c.root), 'test-phase'))) };
    await expect(scoreRun(c, changed, score)).rejects.toThrow('calibration-phase');
    await writeFile(path, bytes);
    await rm(join(c.runDir, 'calibration-phase.json'));
    await expect(scoreRun(c, second, score)).rejects.toThrow('calibration-phase');
    expect(score).toHaveBeenCalledOnce();
  });
});
