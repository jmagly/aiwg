import type { HeldoutAttempt } from '../heldout/types.js';
import { wilsonScoreInterval } from '../qualification/quality.js';
import { d17AttemptsByRow, d17NativeYes } from './calibration.js';
import { holmAdjust, newcombeDifference, twoProportionP } from './multifact-study.js';
import { D17MF_POOL_IDS } from './multifact.js';
import { D17_RENDERING_ARMS, D17_RENDERING_RULES as rules, renderingCellKey, renderingCells, type PreparedRendering } from './rendering-ablation.js';
export interface RenderingOutcome { rowId: string; yesProbability: number }

/** Synthetic/offline summary; live evidence must first pass the shared heldout scorer's integrity/pin checks. */
export function summarizeRenderingAblation(prepared: PreparedRendering, outcomes: readonly RenderingOutcome[]) {
  const rows = new Map(prepared.corpus.rows.map(r => [r.id, r])), seen = new Set<string>();
  for (const o of outcomes) {
    if (!rows.has(o.rowId) || seen.has(o.rowId) || !Number.isFinite(o.yesProbability) || o.yesProbability < 0 || o.yesProbability > 1) {
      throw new Error('rendering outcome membership/duplicate/probability');
    }
    seen.add(o.rowId);
  }
  const byId = new Map(outcomes.map(o => [o.rowId, o.yesProbability]));
  const cells = Object.fromEntries(renderingCells().filter(c => c.split === 'test').map(cell => {
    const expected = prepared.corpus.rows.filter(r => r.split === 'test' && r.slice === cell.key);
    const observed = expected.filter(r => byId.has(r.id));
    const correct = observed.filter(r => (byId.get(r.id)! > 0.5 ? 'yes' : 'no') === prepared.gold.labels[r.id]).length;
    const n = observed.length;
    return [cell.key, { expected: cell.count, n, correct, accuracy: n ? correct / n : null,
      wilson95: n ? wilsonScoreInterval({ events: correct, n, levelBps: 9500 }) : null }];
  }));
  const complete = Object.values(cells).every(c => c.n / c.expected >= rules.coverage);
  const contrasts = D17MF_POOL_IDS.flatMap(pool => D17_RENDERING_ARMS.filter(a => a !== 'faithful').map(arm => {
    const c = cells[renderingCellKey(pool, arm, 'missing-contrastive')]!, b = cells[renderingCellKey(pool, 'faithful', 'missing-contrastive')]!;
    return { pool, arm, ...newcombeDifference(c.correct, c.n, b.correct, b.n),
      p: twoProportionP(c.correct, c.n, b.correct, b.n) };
  }));
  // Frozen families: 12 primary toggles, 3 separate anchor checks.
  const primary = contrasts.filter(c => c.arm !== 'equalized'), anchors = contrasts.filter(c => c.arm === 'equalized');
  const adjusted = new Map([...primary.map((c, i) => [c, holmAdjust(primary.map(c => c.p))[i]] as const),
    ...anchors.map((c, i) => [c, holmAdjust(anchors.map(c => c.p))[i]] as const)]);
  const significant = (c: typeof contrasts[number]) => c.difference !== undefined && c.difference >= rules.minimumImprovement && (adjusted.get(c) ?? 1) <= rules.alpha;
  const pools = D17MF_POOL_IDS.map(pool => {
    const controlsPass = D17_RENDERING_ARMS.every(arm => ['yes', 'relay-off'].every(outcome =>
      (cells[renderingCellKey(pool, arm, outcome)]!.wilson95?.[0] ?? 0) >= rules.controlLowerBound));
    const collapse = (cells[renderingCellKey(pool, 'faithful', 'missing-contrastive')]!.wilson95?.[1] ?? 1) <= rules.collapseUpperBound;
    const anchor = significant(anchors.find(c => c.pool === pool)!);
    const supportedFactors = complete && controlsPass && collapse && anchor ? primary.filter(c => c.pool === pool && significant(c)).map(c => c.arm) : [];
    const verdict = !complete ? 'insufficient' : !controlsPass ? 'control-failure' : !collapse ? 'collapse-not-replicated'
      : !anchor ? 'anchor-not-rescued' : supportedFactors.length ? 'single-factor-rescue' : 'unresolved-interactions-or-distributed-effects';
    return { pool, controlsPass, collapse, anchor, supportedFactors, verdict };
  });
  return { draft: true, evidence: 'offline-unverified', calibrated: false, decision: 'HOLD', coverage: { complete }, cells,
    contrasts: contrasts.map(c => ({ ...c, holmP: adjusted.get(c) ?? null })), pools };
}

/** Uses MF's terminal-success/model/distribution parser; failures are missing, never fabricated no answers. */
export function scoreRenderingAttempts(prepared: PreparedRendering, attempts: readonly HeldoutAttempt[]) {
  const rows = new Set(prepared.corpus.rows.map(r => r.id));
  if (attempts.some(a => !rows.has(a.rowId) || a.requestId !== 'champion')) throw new Error('rendering attempt membership');
  const grouped = d17AttemptsByRow(attempts), outcomes: RenderingOutcome[] = [];
  for (const row of prepared.corpus.rows) {
    const probability = d17NativeYes(grouped.get(row.id) ?? [], row.id, 'champion');
    if (probability !== null) outcomes.push({ rowId: row.id, yesProbability: probability });
  }
  return summarizeRenderingAblation(prepared, outcomes);
}
