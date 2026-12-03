import { createHash } from 'node:crypto';
import { heldoutDigest } from '../heldout/contract.js';
import type { Digest, HeldoutCorpus, HeldoutPreregistration, HeldoutRow } from '../heldout/types.js';
import { D17MF_DEFINITION, D17MF_POOL_IDS, d17MfRenderingCase, type D17MfCell, type D17MfRendering,
  type D17MfLabel, type D17MfWorld } from './multifact.js';
import { assertD17MultifactPrivateSeed, d17MultifactShortcutAudit, dispatchOrder } from './multifact-study.js';

/** Offline draft only: deliberately absent from the paid generator registry until review/approval. */
export const D17_RENDERING_ARMS = ['faithful', 'rule', 'order', 'decoys', 'names', 'equalized'] as const;
export type RenderingArm = typeof D17_RENDERING_ARMS[number];
export const D17_RENDERING_COUNTS = { 'missing-contrastive': 200, yes: 80, 'relay-off': 30 } as const;
export const D17_RENDERING_RULES = Object.freeze({
  status: 'draft pending independent blind-then-unblind development review and operator approval',
  coverage: 0.95, alpha: 0.05, minimumImprovement: 0.15, controlLowerBound: 0.8, collapseUpperBound: 0.5,
  family: '12 two-sided pooled two-proportion z tests: 4 toggles x 3 pools, Holm FWER 0.05',
  attribution: 'per-pool rescue requires replicated faithful collapse, equalized anchor rescue, passing controls and a significant >=0.15 toggle improvement',
  noRescue: 'no identified single factor; interactions or distributed effects remain unresolved',
  decision: 'HOLD',
});
export function renderingLevels(arm: RenderingArm): D17MfRendering {
  return { rule: arm === 'rule' || arm === 'equalized' ? 'exhaustive' : 'd17',
    shuffled: arm === 'order' || arm === 'equalized', decoys: arm === 'decoys' || arm === 'equalized',
    neutralNames: arm === 'names' || arm === 'equalized' };
}
export const renderingCellKey = (pool: string, arm: RenderingArm, outcome: string) => `${pool}_${arm}_${outcome}`;
export function renderingCells() {
  return (['tuning', 'test'] as const).flatMap(split => D17MF_POOL_IDS.flatMap(pool => D17_RENDERING_ARMS.flatMap(arm =>
    (Object.keys(D17_RENDERING_COUNTS) as Array<keyof typeof D17_RENDERING_COUNTS>).map(outcome => ({
      split, pool, arm, outcome, count: split === 'tuning' ? 2 : D17_RENDERING_COUNTS[outcome], key: renderingCellKey(pool, arm, outcome),
    })))));
}
export function assertFreshRenderingSeed(seed: string) {
  assertD17MultifactPrivateSeed(seed);
  if (!/^ra-[0-9a-f]{28}$/.test(seed)) throw new Error('rendering seed requires ra- plus 28 fresh private hex characters');
}
export function prepareRenderingAblation(seed: string, moduleDigest: Digest, sourceDigests: Record<string, Digest>) {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(seed)) throw new Error('rendering seed');
  if (!/^sha256:[a-f0-9]{64}$/.test(moduleDigest) || !Object.keys(sourceDigests).length
    || Object.values(sourceDigests).some(d => !/^sha256:[a-f0-9]{64}$/.test(d))) throw new Error('rendering source pins');
  const rows: HeldoutRow[] = [], labels: Record<string, D17MfLabel> = {}, worlds: Record<string, D17MfWorld> = {};
  const arms: Record<string, RenderingArm> = {};
  for (const cell of renderingCells()) for (let i = 0; i < cell.count; i++) {
    const base: D17MfCell = { ...cell, hops: 1, layout: cell.arm === 'equalized' ? 'equalized' : 'd17-faithful', rule: renderingLevels(cell.arm).rule };
    // Independent names/headers/targets across arms; no paired-outcome inference.
    const generated = d17MfRenderingCase(`${seed}:${cell.arm}`, base, i, renderingLevels(cell.arm));
    const id = createHash('sha256').update(`2871:${seed}:${cell.split}:${cell.key}:${i}`).digest('hex');
    const row = { id, familyId: `ra-${id.slice(0, 32)}`, split: cell.split, slice: cell.key,
      input: { payload: generated.payload }, requests: [{ id: 'champion', arm: 'baseline', definitionId: D17MF_DEFINITION.metadata.id }], localOutcome: null };
    rows.push({ ...row, provenance: { generatorId: 'd17-rendering-draft/offline', seed: `${seed}:${rows.length}:single`, outputDigest: heldoutDigest(row) } });
    labels[id] = generated.label; worlds[id] = generated.world; arms[id] = cell.arm;
  }
  const gold = { schemaVersion: 'decision-d17mf-gold/v1' as const, labels, worlds };
  const corpus: HeldoutCorpus = { schemaVersion: 'decision-heldout-corpus/v1', study: 'D17', syntheticOnly: true,
    provenance: { kind: 'authored-synthetic', seed, generatorDigest: heldoutDigest(sourceDigests), goldDigest: heldoutDigest(gold) },
    definitions: [structuredClone(D17MF_DEFINITION)], rows: dispatchOrder(rows, seed) };
  const analysis = { draft: true, rules: D17_RENDERING_RULES, cells: renderingCells(), sourceDigests,
    dispatchOrderDigest: heldoutDigest(corpus.rows.map(r => r.id)) };
  const preregistration: HeldoutPreregistration = { schemaVersion: 'decision-heldout-preregistration/v1', study: 'D17',
    frozenAt: '2026-12-02T00:00:00Z', corpusDigest: heldoutDigest(corpus), studyAnalysisDigest: heldoutDigest(analysis), scorerDigest: moduleDigest,
    calibration: { scope: 'uncalibrated-diagnostic', allowedModes: ['uncalibrated-diagnostic'] },
    providerFailurePolicy: { maxRetries: 1, maximumSliceFailureBps: 500, retryOnlyTerminal: true }, perRequestTokenBound: 4000,
    outputAndHiddenTokenAllowance: 256, providerOverheadTokens: 512, requestTimeoutMs: 60000, minDispatchIntervalMs: 1000, sessionLimitMs: 1800000 };
  return { corpus, preregistration, gold, arms, analysis };
}
export type PreparedRendering = ReturnType<typeof prepareRenderingAblation>;

/** Reuse all MF learners/features, separately for every arm/pool. Only the all-equalized anchor is a <=0.60 gate. */
export function renderingShortcutAudit(prepared: PreparedRendering) {
  return D17_RENDERING_ARMS.map(arm => ({ arm, report: d17MultifactShortcutAudit({ ...prepared.corpus,
    rows: prepared.corpus.rows.filter(r => prepared.arms[r.id] === arm) }, prepared.gold) }));
}

/** Separate passes prevent accidental exposure of gold or arm/cell names during blind development review. */
export function renderingDevelopmentMaterial(prepared: PreparedRendering, unblind = false) {
  const development = prepared.corpus.rows.filter(r => r.split === 'tuning');
  const ordered = dispatchOrder(development.map(r => ({ ...r, split: 'test' as const })), `${prepared.corpus.provenance.seed}:review`);
  return ordered.map(row => unblind
    ? { rowId: row.id, inputDigest: heldoutDigest(row.input), gold: prepared.gold.labels[row.id], world: prepared.gold.worlds[row.id], arm: prepared.arms[row.id] }
    : { rowId: row.id, inputDigest: heldoutDigest(row.input), payload: row.input.payload });
}
