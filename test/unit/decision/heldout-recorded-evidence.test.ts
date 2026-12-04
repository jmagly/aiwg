import { setup, reply, fake, pin } from './heldout-collector-fixtures.js';
import { writeExecutable } from '../../helpers/write-executable.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { scoreHeldoutStudy } from '../../../src/decision/heldout/collector.js';
import { heldoutDigest, planHeldoutCollection, validateHeldoutInputs } from '../../../src/decision/heldout/contract.js';
import { readHeldoutJournal, scanHeldoutSpend } from '../../../src/decision/heldout/journal.js';
import type { HeldoutStudyModule } from '../../../src/decision/heldout/types.js';
import { generateHeldoutRow } from '../../../src/decision/heldout/generators.js';
import { prepare } from '../../../agentic/code/addons/decision-engine/examples/heldout-collector-offline.mjs';

describe('held-out recorded evidence and study interface', () => {
  const integrity = () => ({ sample_n: 2, uncertainty: { method: 'wilson', levelBps: 9500 }, paired_baseline: { n: 2 },
    integrity_mode: 'locked', fresh_workspace_required: false, fresh_workspace_verified: false, integrity_state: 'verified',
    trusted_score_source: 'locked-artifact-snapshot', compromise_labels: [], weak_signal_reason: null,
    release_gate: { decision: 'HOLD' as const, reasons: ['fixture-only'] } });
  it('AC6/7 rereads evidence before the scorer, rejects forged integrity and never upgrades HOLD or ROLLBACK', async () => {
    const c = await setup();
    c.bundle.preregistration.calibration = { scope: 'calibrated', allowedModes: ['artifact'] };
    c.bundle.approval.calibration = { mode: 'artifact', calibrationArtifactDigest: pin };
    const summary: any = await c.run(fake());
    const score = vi.fn(async () => ({ calibrated: false, decision: 'PROMOTE', candidateQuality: 0.1, baselineQuality: 1, netSavingsUsd: -1 }));
    const module = { prepare, score } as HeldoutStudyModule;
    const metadata = integrity();
    const input = { run: c.runDir, trustedEvidenceDigest: summary.evidenceDigest, trustedApprovalDigest: heldoutDigest(c.bundle.approval),
      module, moduleDigest: c.bundle.preregistration.scorerDigest, gold: c.gold, integrity: metadata, trustedIntegrityDigest: heldoutDigest(metadata) };
    const report = await scoreHeldoutStudy(input);
    expect(report).toMatchObject({ complete: true, decision: 'HOLD', source: 'injected-transport' });
    expect(score.mock.calls[0][0].attempts).toHaveLength(2);
    await expect(scoreHeldoutStudy({ ...input, integrity: { ...metadata, sample_n: 2000 } })).rejects.toThrow('scoring-pins');
    const rollback = { ...metadata, release_gate: { decision: 'ROLLBACK' as const, reasons: ['compromise'] } };
    expect(await scoreHeldoutStudy({ ...input, integrity: rollback, trustedIntegrityDigest: heldoutDigest(rollback) })).toMatchObject({ decision: 'ROLLBACK' });
    const invalid = { ...metadata, sample_n: null };
    await expect(scoreHeldoutStudy({ ...input, integrity: invalid as any, trustedIntegrityDigest: heldoutDigest(invalid) })).rejects.toThrow('integrity-invalid');
    await writeFile(join(c.runDir, '00000002.json'), '{}');
    await expect(scoreHeldoutStudy(input)).rejects.toThrow(); expect(score).toHaveBeenCalledTimes(2);
  });
  it('AC6 detects tampered traces, truncated journals and changed frozen inputs', async () => {
    for (const change of ['trace', 'truncate', 'frozen']) {
      const c = await setup(1); await c.run(fake());
      if (change === 'trace') await writeFile(join(c.runDir, 'trace-1.json'), '[{"changed":true}]');
      else if (change === 'truncate') await rm(join(c.runDir, '00000002.json'));
      else {
        const frozen = JSON.parse(await readFile(join(c.runDir, 'frozen.json'), 'utf8')); frozen.bundle.corpus.rows[0].input.payload = 'changed';
        await writeFile(join(c.runDir, 'frozen.json'), JSON.stringify(frozen));
      }
      await expect(scanHeldoutSpend(c.root, 'D17')).rejects.toThrow();
    }
  });
  it('AC2 applies the preregistered failure tolerance and zero-retry policy', async () => {
    const c = await setup(20); c.bundle.preregistration.providerFailurePolicy.maximumSliceFailureBps = 0;
    c.bundle.preregistration.providerFailurePolicy.maxRetries = 0;
    const transport = vi.fn(async () => new Response('{}', { status: 503 }));
    expect(await c.run(transport)).toMatchObject({ measurementFailures: ['row_0'], reservedUsdMicros: 76 });
    expect(transport).toHaveBeenCalledOnce();
  });
  it('AC3 pre-cancellation makes no reservation; unknown execution blocks all later studies', async () => {
    const c = await setup(); const controller = new AbortController(); controller.abort(); const transport = fake();
    expect(await c.run(transport, { signal: controller.signal })).toMatchObject({ reason: 'cancelled', reservedUsdMicros: 0 });
    expect(transport).not.toHaveBeenCalled();
    c.bundle.approval.runId = 'offline-unknown';
    await c.run(vi.fn(async () => { throw new Error('lost connection'); }));
    c.bundle.approval.runId = 'offline-after-unknown';
    await expect(c.run(transport)).rejects.toThrow('dispatch-locked');
    expect(transport).not.toHaveBeenCalled();
  });
  it('AC1 accounts above-bound observed usage and enforces the portfolio remainder before dispatch', async () => {
    const c = await setup(1);
    await c.run(vi.fn(async (_url: unknown, init?: RequestInit) => reply(init, { usage: { input_tokens: 10000, output_tokens: 0 } })));
    expect((await scanHeldoutSpend(c.root, 'D17')).studyUsdMicros).toBe(1000);
    const next = await setup(1); next.bundle.approval.priorPortfolioSpendUsd = 47.99992;
    const transport = fake(); expect(await next.run(transport)).toMatchObject({ reason: 'budget-exhausted', reservedUsdMicros: 0 });
    expect(transport).not.toHaveBeenCalled();
  });
  it.each(['stdout', 'stderr', 'console.log', 'console.error'] as const)('AC3 suppresses credential-bearing worker output on %s, stops and persists no secret', async channel => {
    const c = await setup(2);
    // Observe the sinks beneath captureQualificationLifetime. Replacing capture itself
    // would hide a regression that scans the bytes but still forwards the secret.
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (channel === 'stdout') process.stdout.write('fake-scoped-reader-value');
      else if (channel === 'stderr') process.stderr.write('fake-scoped-reader-value');
      else if (channel === 'console.log') console.log('fake-scoped-reader-value');
      else console.error('fake-scoped-reader-value');
      return reply(init);
    });
    let result: Awaited<ReturnType<typeof c.run>>;
    let forwarded: unknown[][];
    try {
      result = await c.run(transport);
      forwarded = [...stdout.mock.calls, ...stderr.mock.calls, ...log.mock.calls, ...error.mock.calls];
    } finally {
      stdout.mockRestore(); stderr.mockRestore(); log.mockRestore(); error.mockRestore();
    }
    expect(forwarded).toEqual([]);
    expect(result).toMatchObject({ reason: 'credential-anomaly' });
    expect(transport).toHaveBeenCalledOnce();
    const events = await readHeldoutJournal(c.runDir);
    expect(JSON.stringify(events)).not.toContain('fake-scoped-reader-value');
    expect(events.at(-1)?.attempt.result?.receipt).toBeNull();
  });
  it('AC7 supports a D29 deterministic zero-call row with local evidence, separate from provider measurements', async () => {
    const c = await setup(1); c.bundle.corpus.study = 'D29'; c.bundle.preregistration.study = 'D29'; c.bundle.approval.study = 'D29';
    c.bundle.corpus.rows[0] = generateHeldoutRow('heldout-lamp/v1', 'fresh-example:0:local');
    const transport = fake(); expect(await c.run(transport)).toMatchObject({ status: 'complete', completedRows: 1, reservedUsdMicros: 0 });
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('AC5 source-only CLI help, example generation, prepare and live gates do not invoke build or a resolver', async () => {
    const c = await setup();
    const cli = resolve('tools/decision/heldout-study.mjs');
    const blocked = spawnSync(process.execPath, [cli, '--collect-approved', 'missing', pin, c.root],
      { encoding: 'utf8', timeout: 10000, env: { ...process.env, AIWG_DECISION_HELDOUT_LIVE: '' } });
    expect(blocked.status).toBe(1); expect(blocked.stderr).toContain('Held-out collector refused');
    const help = spawnSync(process.execPath, [cli], { encoding: 'utf8', timeout: 10000 });
    expect(help.status).toBe(0); expect(help.stdout).toContain('--prepare');
    const generated = await prepare('independent-seed');
    expect(generated.corpus.rows[0].input.payload).toMatch(/world w-[a-f0-9]{16}, lamp/);
    expect(generated.corpus.rows[0].input.payload).not.toContain('independent-seed');
    expect(generated.gold).toEqual({ example_0: 'yes', example_1: 'no' });
    expect(() => validateHeldoutInputs(generated.corpus, generated.preregistration)).not.toThrow();
    const planned = await planHeldoutCollection(c.bundle, heldoutDigest(c.bundle.approval));
    expect(planned).toMatchObject({ providerCalls: 0, maximumAttempts: 4, reservedTokens: 4054, reservedUsdMicros: 304, fitsBeforeStop: true });
    const real = await vi.importActual<typeof import('../../../src/decision/context-live-qualification.js')>('../../../src/decision/context-live-qualification.js');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10000 }).trim();
    expect(head).toMatch(/^[a-f0-9]{40}$/);
    await expect(real.assertContextLiveSource(process.cwd(), '0'.repeat(40))).rejects.toThrow();
    expect(await readdir(c.root)).toEqual([]);
    const bin = join(c.root, 'bin'); await mkdir(bin);
    await writeExecutable(join(bin, 'aiwg'), '#!/usr/bin/env node\nprocess.stdout.write(' + JSON.stringify(JSON.stringify({ artifact_root: c.root })) + ');\n');
    await writeExecutable(join(bin, 'npm'), '#!/usr/bin/env node\nprocess.exit(99);\n');
    const prepared = spawnSync(process.execPath, [cli, '--prepare', resolve('agentic/code/addons/decision-engine/examples/heldout-collector-offline.mjs'), 'cli-seed', join(c.root, 'prepared')],
      { encoding: 'utf8', timeout: 10000, env: { ...process.env, PATH: bin + ':' + process.env.PATH } });
    expect(prepared.status, prepared.stderr).toBe(0);
    expect(JSON.parse(prepared.stdout).providerCalls).toBe(0);
    const saved = JSON.parse(await readFile(join(c.root, 'prepared/corpus.json'), 'utf8'));
    expect(saved.provenance.seed).toBe('cli-seed');
    expect(JSON.parse(await readFile(join(c.root, 'prepared/approval-template.json'), 'utf8')).approved).toBe(false);
  });
});
