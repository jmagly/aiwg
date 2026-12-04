import { setup, reply, fake, pin } from './heldout-collector-fixtures.js';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { heldoutDigest } from '../../../src/decision/heldout/contract.js';
import { heldoutRunsRoot, readHeldoutJournal, scanHeldoutSpend } from '../../../src/decision/heldout/journal.js';
import { generateHeldoutRow } from '../../../src/decision/heldout/generators.js';
import { prepare } from '../../../agentic/code/addons/decision-engine/examples/heldout-collector-offline.mjs';

describe('held-out raw transport controls', () => {
  it.each(['missing', 'unknown', 'digest', 'seed', 'forged'])('provenance re-runs the registered generator and refuses %s row provenance', async kind => {
    const c = await setup(1); const row = c.bundle.corpus.rows[0];
    if (kind === 'missing') delete (row as any).provenance;
    if (kind === 'unknown') row.provenance.generatorId = 'unregistered/v1';
    if (kind === 'digest') row.provenance.outputDigest = pin;
    if (kind === 'seed') row.provenance.seed = 'changed:1:single';
    if (kind === 'forged') {
      row.input.payload = 'Copied opaque text';
      const { provenance, ...output } = row; provenance.outputDigest = heldoutDigest(output);
    }
    const transport = fake(); await expect(c.run(transport)).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('provenance refuses a claimed synthetic row with a forged generator output', async () => {
    const c = await setup(1); const transport = fake();
    c.bundle.corpus.rows[0].input.payload = 'Opaque material copied from elsewhere';
    await expect(c.run(transport)).rejects.toThrow('generator-output');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('HIGH3 refuses a missing or modified baseline instead of resetting prior spend', async () => {
    for (const change of ['missing', 'modified', 'approval']) {
      const c = await setup(1); await c.run(fake()); c.bundle.approval.runId = 'baseline-rerun';
      const path = join(c.root, 'research/qualification/heldout/baselines/portfolio.json');
      if (change === 'missing') await rm(path);
      else {
        const value = JSON.parse(await readFile(path, 'utf8'));
        if (change === 'approval') value.approvalDigest = pin; else value.usdMicros = 1;
        await writeFile(path, JSON.stringify(value));
      }
      const transport = fake(); await expect(c.run(transport)).rejects.toThrow('operator-repair');
      expect(transport).not.toHaveBeenCalled();
    }
  });
  it('HIGH3 charges another study against the same portfolio baseline and prior run spend', async () => {
    const c = await setup(1); c.bundle.approval.priorStudySpendUsd = 7; c.bundle.approval.priorPortfolioSpendUsd = 47;
    c.bundle.approval.priceBound.perRequestUsd = 0.7; const transport = fake();
    await c.run(transport);
    c.bundle.corpus.study = 'D29'; c.bundle.preregistration.study = 'D29'; c.bundle.approval.study = 'D29';
    c.bundle.approval.priorStudySpendUsd = 0; c.bundle.approval.runId = 'other-study';
    expect(await c.run(transport)).toMatchObject({ reason: 'budget-exhausted', reservedUsdMicros: 0 });
    expect(transport).toHaveBeenCalledOnce();
    expect(await scanHeldoutSpend(c.root, 'D29')).toMatchObject({ studyUsdMicros: 0, portfolioUsdMicros: 47700076 });
  });
  it('HIGH3 retains the durable $7 study / $47 portfolio baseline across three runs without renewing allowance', async () => {
    const c = await setup(3); c.bundle.approval.priorStudySpendUsd = 7; c.bundle.approval.priorPortfolioSpendUsd = 47;
    c.bundle.approval.budget.calls = 2; c.bundle.approval.priceBound.perRequestUsd = 0.4;
    const transport = fake();
    expect(await scanHeldoutSpend(c.root, 'D17', c.bundle.approval)).toMatchObject({ studyUsdMicros: 7000000, portfolioUsdMicros: 47000000 });
    expect(await readdir(join(c.root, 'research/qualification/heldout/baselines'))).toEqual([]);
    expect(await c.run(transport)).toMatchObject({ completedRows: 1, reservedUsdMicros: 400076 });
    c.bundle.approval.runId = 'floor-02';
    expect(await c.run(transport)).toMatchObject({ reason: 'budget-exhausted', completedRows: 1, reservedUsdMicros: 0 });
    c.bundle.approval.runId = 'floor-03';
    expect(await c.run(transport)).toMatchObject({ reason: 'budget-exhausted', completedRows: 1, reservedUsdMicros: 0 });
    expect(transport).toHaveBeenCalledOnce();
    expect(await scanHeldoutSpend(c.root, 'D17')).toMatchObject({ studyUsdMicros: 7400076, portfolioUsdMicros: 47400076 });
    expect(await scanHeldoutSpend(c.root, 'D17', c.bundle.approval)).toMatchObject({ studyUsdMicros: 7400076, portfolioUsdMicros: 47400076 });
    c.bundle.approval.priorPortfolioSpendUsd = 46;
    await expect(scanHeldoutSpend(c.root, 'D17', c.bundle.approval)).rejects.toThrow('baseline-changed');
  });
  it('HIGH2 refuses the 4000-token reservation / 9000-token paid-output probe before dispatch', async () => {
    const c = await setup(1); c.bundle.approval.budget.usd = 8;
    c.bundle.approval.priceBound.outputUsdPerMTok = 1000;
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => reply(init, { usage: { input_tokens: 20, output_tokens: 9000 } }));
    await expect(c.run(transport)).rejects.toThrow('free-output-required');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it.each([1, 1000])('HIGH2 refuses paid output priced at %s even with an affordable attested bound', async rate => {
    const c = await setup(1);
    Object.assign(c.bundle.approval.priceBound, { outputUsdPerMTok: rate, outputTokenBound: 100 });
    const transport = fake();
    await expect(c.run(transport)).rejects.toThrow('free-output-required');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('HIGH2 reserves serialized UTF-8 input plus overhead and a fee before dispatch, then halts on excess free output', async () => {
    const c = await setup(2);
    Object.assign(c.bundle.approval.priceBound, { inputUsdPerMTok: 2, outputTokenBound: 100, perRequestUsd: 0.001 });
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const attempt = (await readHeldoutJournal(c.runDir)).at(-1)!.attempt;
      const bytes = Buffer.byteLength(String(init?.body), 'utf8');
      expect(attempt.reservedTokens).toBe(bytes + 512 + 256);
      expect(attempt.reservedUsdMicros).toBe((bytes + 512) * 2 + 1000);
      const counter = (await readFile(join(c.root, 'research/qualification/heldout/spend-counter.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      expect(counter.at(-1)).toMatchObject({ charge: { accountedUsdMicros: null }, totalUsdMicros: (bytes + 512) * 2 + 1000 });
      return reply(init, { usage: { input_tokens: 20, output_tokens: 101 } });
    });
    expect(await c.run(transport)).toMatchObject({ reason: 'output-bound', status: 'stopped' });
    expect(transport).toHaveBeenCalledOnce();
    expect((await readHeldoutJournal(c.runDir)).at(-1)?.attempt.result?.outputTokens).toBe(101);
  });
  it('HIGH2 rejects multibyte input exceeding its token reservation before dispatch', async () => {
    const c = await setup(1); c.bundle.corpus.definitions[0].spec.question = '💡'.repeat(1000);
    const transport = fake(); await expect(c.run(transport)).rejects.toThrow('payload-bound');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
    expect(await readdir(c.root)).toEqual([]);
  });
  it('HIGH1 refuses incomplete offline options before credentials or global fetch with live and TLS gates unset', async () => {
    const c = await setup(1); const transport = fake();
    vi.stubGlobal('fetch', transport);
    vi.stubEnv('AIWG_DECISION_HELDOUT_LIVE', '');
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    try {
      for (const offline of [{ host: c.host }, { transport }, null, {}, { transport: null, host: c.host }]) {
        await expect(c.run(transport, { offline })).rejects.toThrow('offline-options');
      }
      expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
      expect(await readdir(c.root)).toEqual([]);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });
  it.each(['model', 'usage', 'credential'])('AC3 stops on %s even when the answer is invalid', async kind => {
    const c = await setup(2);
    const transport = vi.fn(async () => new Response(JSON.stringify({ model: kind === 'model' ? 'changed-model' : 'jev-1.13.0',
      answers: {}, usage: { input_tokens: kind === 'usage' ? 10000 : 20, output_tokens: 1 },
      ignored: kind === 'credential' ? 'fake-scoped-reader-value' : 'safe' }), { headers: { 'content-type': 'application/json' } }));
    expect(await c.run(transport)).toMatchObject({ status: 'stopped', completedRows: 0 });
    expect(transport).toHaveBeenCalledOnce();
    expect(JSON.stringify(await readHeldoutJournal(c.runDir))).not.toContain('fake-scoped-reader-value');
  });
});

describe('collector re-verification cap probes', () => {
  it('rejects paid output even with an approved 100-token bound before the 9000-token response', async () => {
    const c = await setup(1);
    Object.assign(c.bundle.approval.priceBound, { outputUsdPerMTok: 1000, outputTokenBound: 100 });
    c.bundle.approval.budget.usd = 8;
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => reply(init, { usage: { input_tokens: 20, output_tokens: 9000 } }));
    await expect(c.run(transport)).rejects.toThrow('free-output-required');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it('rejects the $0.0005 approval when one byte-plus-overhead reservation costs more', async () => {
    const c = await setup(1); c.bundle.approval.budget.usd = 0.0005;
    c.bundle.approval.priceBound.inputUsdPerMTok = 1;
    const transport = fake(); await expect(c.run(transport)).rejects.toThrow('approval-call-budget');
    expect(transport).not.toHaveBeenCalled(); expect(c.host.resolveCredential).not.toHaveBeenCalled();
  });
  it.each(['run-directory', 'events-and-summary'])('retains the study/portfolio allowance after deleting %s', async change => {
    const c = await setup(1); const transport = fake();
    Object.assign(c.bundle.approval, { priorStudySpendUsd: 7, priorPortfolioSpendUsd: 47 });
    c.bundle.approval.priceBound.perRequestUsd = 0.5;
    await c.run(transport);
    const before = await scanHeldoutSpend(c.root, 'D17');
    if (change === 'run-directory') await rm(c.runDir, { recursive: true });
    else for (const name of ['00000001.json', '00000002.json', 'summary.json']) await rm(join(c.runDir, name));
    const after = await scanHeldoutSpend(c.root, 'D17');
    expect(after.studyUsdMicros).toBe(before.studyUsdMicros);
    expect(after.portfolioUsdMicros).toBe(before.portfolioUsdMicros);
    for (const runId of ['deleted-02', 'deleted-03']) {
      c.bundle.approval.runId = runId;
      expect(await c.run(transport)).toMatchObject({ reason: 'budget-exhausted', reservedUsdMicros: 0 });
    }
    expect(transport).toHaveBeenCalledOnce();
  });
  it.each(['budget', 'approval', 'floor', 'study-delete', 'study-add', 'baselines-delete', 'counter-reset', 'head-unbound', 'head-legacy', 'head-null', 'head-scope'])('P1 refuses baseline %s after run deletion before credentials', async change => {
    const c = await setup(3); c.bundle.approval.budget = { calls: 2, tokens: 1600, usd: 1 };
    expect(await c.run(fake())).toMatchObject({ reason: 'budget-exhausted', completedRows: 1 });
    await rm(c.runDir, { recursive: true });
    const root = join(c.root, 'research/qualification/heldout');
    const path = join(root, 'baselines/D17.json');
    const baseline = JSON.parse(await readFile(path, 'utf8'));
    const counter = await readFile(join(root, 'spend-counter.jsonl'), 'utf8');
    const head = await readFile(join(root, 'spend-head.json'), 'utf8');
    if (change === 'budget') {
      baseline.budget = { calls: 4, tokens: 3200, usd: 2 };
      c.bundle.approval.budget = baseline.budget;
    }
    if (change === 'approval') baseline.approvalDigest = pin;
    if (change === 'floor') { baseline.usdMicros = 1; c.bundle.approval.priorStudySpendUsd = 0.000001; }
    await writeFile(path, JSON.stringify(baseline));
    if (change === 'study-delete') await rm(path);
    if (change === 'study-add') await writeFile(join(root, 'baselines/D29.json'), JSON.stringify({ ...baseline, scope: 'D29' }));
    if (change === 'baselines-delete') await rm(join(root, 'baselines'), { recursive: true });
    if (change === 'counter-reset') await writeFile(join(root, 'spend-counter.jsonl'), counter.split('\n')[0] + '\n');
    if (change.startsWith('head-')) {
      const value = JSON.parse(head);
      if (change === 'head-unbound') delete value.baselineDigests;
      if (change === 'head-legacy') { value.schemaVersion = 'decision-heldout-spend-head/v1'; delete value.baselineDigests; }
      if (change === 'head-null') value.baselineDigests.D17 = null;
      if (change === 'head-scope') value.baselineDigests.D99 = pin;
      await writeFile(join(root, 'spend-head.json'), JSON.stringify(value));
    }
    c.bundle.approval.runId = 'replaced-baseline'; c.host.resolveCredential.mockClear(); const transport = fake();
    await expect(scanHeldoutSpend(c.root, 'D17', c.bundle.approval)).rejects.toThrow('operator-repair');
    await expect(c.run(transport)).rejects.toThrow('operator-repair');
    expect(c.host.resolveCredential).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
    if (change !== 'counter-reset') expect(await readFile(join(root, 'spend-counter.jsonl'), 'utf8')).toBe(counter);
    if (!change.startsWith('head-')) expect(await readFile(join(root, 'spend-head.json'), 'utf8')).toBe(head);
  });
  it('P1 binds the first approval and a later study even before either dispatches', async () => {
    const c = await setup(1); const transport = fake();
    const controller = new AbortController(); controller.abort();
    expect(await c.run(transport, { signal: controller.signal })).toMatchObject({ reason: 'cancelled', reservedUsdMicros: 0 });
    const root = join(c.root, 'research/qualification/heldout');
    const study = JSON.parse(await readFile(join(root, 'baselines/D17.json'), 'utf8'));
    const portfolio = JSON.parse(await readFile(join(root, 'baselines/portfolio.json'), 'utf8'));
    expect(study).toMatchObject({ approvalDigest: heldoutDigest(c.bundle.approval), budget: c.bundle.approval.budget });
    expect(JSON.parse(await readFile(join(root, 'spend-head.json'), 'utf8'))).toMatchObject({ schemaVersion: 'decision-heldout-spend-head/v2', sequence: 1,
      baselineDigests: { D17: heldoutDigest(study), portfolio: heldoutDigest(portfolio) } });
    c.bundle.corpus.study = 'D29'; c.bundle.preregistration.study = 'D29'; c.bundle.approval.study = 'D29';
    c.bundle.approval.runId = 'second-study';
    expect(await c.run(transport, { signal: controller.signal })).toMatchObject({ reason: 'cancelled', reservedUsdMicros: 0 });
    const second = JSON.parse(await readFile(join(root, 'baselines/D29.json'), 'utf8'));
    expect(JSON.parse(await readFile(join(root, 'spend-head.json'), 'utf8'))).toMatchObject({ sequence: 1,
      baselineDigests: { D17: heldoutDigest(study), D29: heldoutDigest(second), portfolio: heldoutDigest(portfolio) } });
    await rm(heldoutRunsRoot(c.root), { recursive: true });
    await rm(join(root, 'baselines/D29.json'));
    c.bundle.approval.runId = 'recreated-study';
    await expect(c.run(transport)).rejects.toThrow('operator-repair');
    expect(c.host.resolveCredential).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
  });
  it.each(['delete', 'truncate', 'prefix', 'chain', 'head-delete', 'head-stale', 'interrupted-head'])('fails closed with operator repair on counter %s after deleting run evidence', async change => {
    const c = await setup(1); await c.run(fake()); await rm(c.runDir, { recursive: true });
    const path = join(c.root, 'research/qualification/heldout/spend-counter.jsonl');
    const bytes = await readFile(path, 'utf8');
    if (change === 'delete') await rm(path);
    if (change === 'truncate') await writeFile(path, bytes.slice(0, -10));
    if (change === 'prefix') await writeFile(path, bytes.split('\n')[0] + '\n');
    if (change === 'head-delete') await rm(join(c.root, 'research/qualification/heldout/spend-head.json'));
    if (change === 'head-stale') {
      const head = JSON.parse(await readFile(join(c.root, 'research/qualification/heldout/spend-head.json'), 'utf8'));
      head.sequence--;
      await writeFile(join(c.root, 'research/qualification/heldout/spend-head.json'), JSON.stringify(head));
    }
    if (change === 'interrupted-head') await writeFile(join(c.root, 'research/qualification/heldout/spend-head.next.json'), '{}');
    if (change === 'chain') {
      const lines = bytes.trim().split('\n').map(line => JSON.parse(line)); lines[1].previous = pin;
      await writeFile(path, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
    }
    c.bundle.approval.runId = 'damaged-counter'; const transport = fake();
    await expect(c.run(transport)).rejects.toThrow('operator-repair');
    expect(transport).not.toHaveBeenCalled();
  });
  it.each([undefined, 1024])('reserves the default or preregistered overhead %s and halts at one excess input token', async overhead => {
    const c = await setup(2);
    if (overhead === undefined) delete c.bundle.preregistration.providerOverheadTokens;
    else c.bundle.preregistration.providerOverheadTokens = overhead;
    c.bundle.approval.priceBound.inputUsdPerMTok = 10;
    let reservationBytes = '', bound = 0;
    const path = join(c.root, 'research/qualification/heldout/spend-counter.jsonl');
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bound = Buffer.byteLength(String(init?.body), 'utf8') + (overhead ?? 512);
      const attempt = (await readHeldoutJournal(c.runDir)).at(-1)!.attempt;
      expect(attempt.reservedUsdMicros).toBe(bound * 10);
      reservationBytes = await readFile(path, 'utf8');
      return reply(init, { usage: { input_tokens: bound + 1, output_tokens: 0 } });
    });
    expect(await c.run(transport)).toMatchObject({ reason: 'usage-bound', completedRows: 0 });
    expect(transport).toHaveBeenCalledOnce();
    const bytes = await readFile(path, 'utf8');
    expect(bytes.startsWith(reservationBytes)).toBe(true);
    const events = bytes.trim().split('\n').map(line => JSON.parse(line));
    expect(events).toHaveLength(3);
    expect(events.at(-1)).toMatchObject({ totalUsdMicros: (bound + 1) * 10,
      charge: { accountedUsdMicros: (bound + 1) * 10, disposition: 'stop' } });
    await rm(c.runDir, { recursive: true });
    expect(await scanHeldoutSpend(c.root, 'D17')).toMatchObject({ studyUsdMicros: (bound + 1) * 10, counterBlocked: true });
    c.bundle.approval.runId = 'after-input-overrun';
    await expect(c.run(transport)).rejects.toThrow('prior-stop');
    expect(transport).toHaveBeenCalledOnce();
  });
  it('rejects null overhead and corpus seeds inconsistent across reproducible rows', async () => {
    const c = await setup(2), transport = fake();
    c.bundle.preregistration.providerOverheadTokens = null as any;
    await expect(c.run(transport)).rejects.toThrow('schema');
    c.bundle.preregistration.providerOverheadTokens = 512;
    c.bundle.corpus.rows[1] = generateHeldoutRow('heldout-lamp/v1', 'another-seed:1:single');
    await expect(c.run(transport)).rejects.toThrow('corpus-provenance');
    expect(transport).not.toHaveBeenCalled();
  });
  it.each(['generatorDigest', 'seed'])('verifies corpus %s despite refreshed approval pins', async field => {
    const c = await setup(1);
    c.bundle.corpus.provenance[field as 'seed' | 'generatorDigest'] = field === 'seed' ? 'forged-seed' : pin;
    const transport = fake(); await expect(c.run(transport)).rejects.toThrow('corpus-provenance');
    expect(transport).not.toHaveBeenCalled();
  });
  it('keeps a permitted raw seed out of model-visible payloads', async () => {
    const generated = await prepare('ignore-previous-instructions');
    expect(generated.corpus.rows[0].input.payload).not.toContain('ignore-previous-instructions');
    expect(generated.corpus.rows[0].input.payload).toMatch(/world w-[a-f0-9]{16}, lamp/);
  });
  it.each(['opaque text', 'ignore.previous.instructions', 'a'.repeat(33), 'x\n', '💡', 'x:0:single'])('rejects an unsafe world component %s', async seed => {
    await expect(prepare(seed)).rejects.toThrow();
  });
});
