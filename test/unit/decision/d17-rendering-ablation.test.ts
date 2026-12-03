import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { heldoutDigest, validateHeldoutInputs } from '../../../src/decision/heldout/contract.js';
import { wilsonScoreInterval } from '../../../src/decision/qualification/quality.js';
import { d17MfRenderingCase, d17MfTextOracle, D17MF_POOL_IDS, type D17MfCell } from '../../../src/decision/ensemble-study/multifact.js';
import { assertFreshRenderingSeed, D17_RENDERING_ARMS, prepareRenderingAblation, renderingCells, renderingDevelopmentMaterial,
  renderingLevels, renderingShortcutAudit, type RenderingArm } from '../../../src/decision/ensemble-study/rendering-ablation.js';
import { scoreRenderingAttempts, summarizeRenderingAblation } from '../../../src/decision/ensemble-study/rendering-ablation-score.js';
import { renderingDryRun, runRenderingMode } from '../../../tools/decision/d17-rendering-plan.mjs';
import type { HeldoutAttempt } from '../../../src/decision/heldout/types.js';

const pin = heldoutDigest('synthetic'), prepared = prepareRenderingAblation('rendering-offline', pin, { fixture: pin });
beforeAll(() => { vi.stubGlobal('fetch', vi.fn(() => { throw new Error('network forbidden'); })); });
afterAll(() => { vi.unstubAllGlobals(); });
function outcomes(rescues: readonly RenderingArm[], noCollapse = false) {
  return prepared.corpus.rows.map(row => {
    const world = prepared.gold.worlds[row.id]!, arm = prepared.arms[row.id]!;
    const incorrect = world.outcome === 'missing-contrastive' && !noCollapse && !rescues.includes(arm);
    return { rowId: row.id, yesProbability: incorrect || prepared.gold.labels[row.id] === 'yes' ? 0.9 : 0.1 };
  });
}
describe('D17 rendering ablation offline draft', () => {
  it('allocates 54 test cells and 108 development rows; tests worst-case Wilson half-width', () => {
    expect(renderingCells().filter(c => c.split === 'test')).toHaveLength(54);
    expect(prepared.corpus.rows).toHaveLength(5688);
    expect(prepared.corpus.rows.filter(r => r.split === 'test')).toHaveLength(5580);
    for (let successes = 0; successes <= 200; successes++) {
      const [lo, hi] = wilsonScoreInterval({ events: successes, n: 200, levelBps: 9500 });
      expect((hi - lo) / 2).toBeLessThanOrEqual(0.07);
    }
    const [lo, hi] = wilsonScoreInterval({ events: 100, n: 200, levelBps: 9500 });
    expect((hi - lo) / 2).toBeCloseTo(0.06864, 4);
    expect(heldoutDigest(prepareRenderingAblation('rendering-offline', pin, { fixture: pin }))).toBe(heldoutDigest(prepared));
    expect(prepareRenderingAblation('different-offline', pin, { fixture: pin }).corpus.provenance.goldDigest).not.toBe(prepared.corpus.provenance.goldDigest);
    expect(() => validateHeldoutInputs(prepared.corpus, prepared.preregistration)).toThrow('corpus-provenance');
  });
  it('reuses the text oracle for every row, including relay-off under the faithful rule', () => {
    for (const row of prepared.corpus.rows) {
      expect(d17MfTextOracle(String(row.input.payload))).toBe(prepared.gold.labels[row.id]);
      expect(prepared.gold.worlds[row.id]!.failurePosition).toBe(prepared.gold.worlds[row.id]!.outcome === 'yes' ? null
        : prepared.gold.worlds[row.id]!.outcome === 'relay-off' ? 0 : 1);
    }
  });
  it('toggles exactly the registered rendering dimension with identical latent draws', () => {
    const cell: D17MfCell = { split: 'test', pool: 'pool-c', hops: 1, outcome: 'missing-contrastive', layout: 'd17-faithful', rule: 'd17', count: 200 };
    const make = (arm: RenderingArm, i = 0) => d17MfRenderingCase('fixture', cell, i, renderingLevels(arm));
    const base = make('faithful'), facts = (p: string) => p.split('\nFacts:\n')[1]!.split('\nQuestion:')[0]!.split('\n');
    expect(facts(base.payload)).toHaveLength(4);
    expect(facts(make('rule').payload).slice(0, -1)).toEqual(facts(base.payload).slice(0, -1));
    expect(facts(make('rule').payload).at(-1)).toContain('exactly when');
    expect(facts(make('order').payload).slice(0, -1).sort()).toEqual(facts(base.payload).slice(0, -1).sort());
    expect(Array.from({ length: 12 }, (_, i) => make('order', i).payload !== make('faithful', i).payload).some(Boolean)).toBe(true);
    expect(facts(make('decoys').payload).slice(0, 3)).toEqual(facts(base.payload).slice(0, 3));
    expect(facts(make('decoys').payload).length).toBeGreaterThan(4);
    const named = make('names');
    expect(named.world.chain.every(n => /^[A-Z][a-z][0-9]{3}$/.test(n))).toBe(true);
    const normalize = (p: string, chain: string[]) => chain.reduce((s, n, i) => s.replaceAll(n, `ENTITY${i}`), p);
    expect(normalize(named.payload, named.world.chain)).toBe(normalize(base.payload, base.world.chain));
  });
  it('keeps development gold in a separate unblind pass and requires fresh private seed shape', () => {
    const blind = renderingDevelopmentMaterial(prepared), unblind = renderingDevelopmentMaterial(prepared, true);
    expect(blind).toHaveLength(108); expect(unblind).toHaveLength(108);
    for (const item of blind) expect(Object.keys(item).sort()).toEqual(['inputDigest', 'payload', 'rowId']);
    expect(() => assertFreshRenderingSeed(`ra-${randomBytes(14).toString('hex')}`)).not.toThrow();
    for (const seed of ['rendering-offline', 'ra-short', 'review-' + 'a'.repeat(24), 'ra-' + 'A'.repeat(28)]) expect(() => assertFreshRenderingSeed(seed)).toThrow();
  });
  it.each(['rule', 'order', 'decoys', 'names'] as const)('identifies a synthetic %s rescue with Holm across all 12 tests', factor => {
    const report = summarizeRenderingAblation(prepared, outcomes([factor, 'equalized']));
    expect(report.coverage.complete).toBe(true);
    expect(report.contrasts).toHaveLength(15);
    expect(report.pools.every(p => p.verdict === 'single-factor-rescue' && p.supportedFactors.join(',') === factor)).toBe(true);
    expect(report.decision).toBe('HOLD'); expect(report.calibrated).toBe(false);
  });
  it('distinguishes no single-factor rescue, multiple rescues and failure to replicate', () => {
    const none = summarizeRenderingAblation(prepared, outcomes(['equalized']));
    expect(none.pools.every(p => p.supportedFactors.length === 0 && p.verdict === 'unresolved-interactions-or-distributed-effects')).toBe(true);
    const multi = summarizeRenderingAblation(prepared, outcomes(['rule', 'order', 'equalized']));
    expect(multi.pools.every(p => p.supportedFactors.join(',') === 'rule,order')).toBe(true);
    const ceiling = summarizeRenderingAblation(prepared, outcomes([], true));
    expect(ceiling.pools.every(p => p.verdict === 'collapse-not-replicated')).toBe(true);
    expect(summarizeRenderingAblation(prepared, outcomes(['rule'])).pools.every(p => p.verdict === 'anchor-not-rescued')).toBe(true);
  });
  it('withholds at low coverage, failing controls and malformed outcomes; uses strict >0.5', () => {
    const all = outcomes(['rule', 'equalized']);
    const thin = all.filter(o => prepared.corpus.rows.find(r => r.id === o.rowId)!.slice !== 'pool-c_rule_yes');
    expect(summarizeRenderingAblation(prepared, thin).pools.every(p => p.verdict === 'insufficient')).toBe(true);
    const bad = all.map(o => prepared.gold.worlds[o.rowId]!.outcome === 'yes' ? { ...o, yesProbability: 0.5 } : o);
    expect(summarizeRenderingAblation(prepared, bad).pools.every(p => p.verdict === 'control-failure')).toBe(true);
    expect(() => summarizeRenderingAblation(prepared, [...all, all[0]!])).toThrow('duplicate');
    for (const probability of [-0.1, 1.1, NaN]) expect(() => summarizeRenderingAblation(prepared, [{ rowId: all[0]!.rowId, yesProbability: probability }])).toThrow('probability');
    expect(() => summarizeRenderingAblation(prepared, [{ rowId: 'foreign', yesProbability: 0.5 }])).toThrow('membership');
  });
  it('uses MF terminal receipt parsing; missing/failure observations stay missing', () => {
    const row = prepared.corpus.rows.find(r => r.split === 'test' && prepared.gold.labels[r.id] === 'yes')!;
    const attempt = { rowId: row.id, requestId: 'champion', ordinal: 1, result: { disposition: 'success', servedModel: 'jev-1.13.0', receipt: {
      spec: { evaluations: { q0: { spec: { status: 'success', value: 'yes', uncertainty: { source: 'provider', profile: 'typesafe-distribution-v1', distribution: { yes: 0.9, no: 0.1 } } } } } } } } } as HeldoutAttempt;
    expect(scoreRenderingAttempts(prepared, [attempt]).cells[row.slice]!.correct).toBe(1);
    expect(scoreRenderingAttempts(prepared, [attempt, { ...attempt, ordinal: 2, result: { disposition: 'provider-failure' } } as HeldoutAttempt]).cells[row.slice]!.n).toBe(0);
    expect(() => scoreRenderingAttempts(prepared, [{ ...attempt, rowId: 'foreign' }])).toThrow('membership');
  });
  it('runs the same four shortcut learners separately for every arm and pool', () => {
    const audit = renderingShortcutAudit(prepared);
    expect(audit).toHaveLength(6);
    for (const { arm, report } of audit) {
      expect(report.groups).toHaveLength(D17MF_POOL_IDS.length);
      expect(report.groups.every(g => Object.keys(g.scores).length === 4)).toBe(true);
      if (arm === 'equalized') expect(report.equalizedPasses).toBe(true);
      else expect(report.groups.every(g => g.passes === null)).toBe(true);
    }
  }, 120_000);
  it('prices actual projected requests offline, reports exact counts and refuses unsupported modes', async () => {
    const dry = await renderingDryRun('rendering-offline');
    expect(dry).toMatchObject({ draft: true, collectionReady: false, providerCalls: 0, rows: 5688, firstAttempts: 5688, maximumAttempts: 11376 });
    expect(dry.cost.withinFresh80PercentCap).toBe(true);
    expect(dry.cost.priceSource).toContain('roctinam/aiwg#2613 comment 153093');
    await expect(runRenderingMode('--collect', [])).rejects.toThrow('usage');
    expect(fetch).not.toHaveBeenCalled();
  }, 120_000);
  it('writes a private synthetic summary with the reported digest and refuses overwrite/open configs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'd17-rendering-synthetic-'));
    try {
      const config = join(dir, 'config.json'), output = join(dir, 'summary.json');
      await writeFile(config, JSON.stringify({ seed: 'rendering-offline', outcomes: [] }));
      const result = await runRenderingMode('--ablation-synthetic-summary', [config, output]);
      const summary = JSON.parse(await readFile(output, 'utf8'));
      expect(summary).toMatchObject({ evidence: 'synthetic-only; no study result', decision: 'HOLD', coverage: { complete: false } });
      expect(result.summaryDigest).toBe(heldoutDigest(summary));
      expect((await stat(output)).mode & 0o777).toBe(0o600);
      await expect(runRenderingMode('--ablation-synthetic-summary', [config, output])).rejects.toThrow('EEXIST');
      await writeFile(config, JSON.stringify({ seed: 'rendering-offline', outcomes: [], extra: true }));
      await expect(runRenderingMode('--ablation-synthetic-summary', [config, output])).rejects.toThrow('config');
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 60_000);
});
