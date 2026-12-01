// Frozen #4612 edge-only best-first search and score-blind uniform control construction.
import { corpusBaselineEdges, corpusNodes, validateCorpusEdges, type CorpusEdge } from './corpus-flow.js';
import { random, shuffle } from './pilot-files.js';
import type { EvalResult } from './models/types.js';

export const edgeKey = (edges: CorpusEdge[]) => JSON.stringify([...edges].sort(compareEdge));
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function compareEdge(a: CorpusEdge, b: CorpusEdge) { return lexical(a[0], b[0]) || lexical(a[1], b[1]); }
export const allowedPairs: CorpusEdge[] = corpusNodes.flatMap(a => corpusNodes.filter(b => a !== b)
  .map(b => [a, b] as CorpusEdge)).sort(compareEdge);
export function valid(edges: CorpusEdge[]) {
  try { validateCorpusEdges(edges); return true; } catch { return false; }
}
export function totals(rows: EvalResult[], denominator = rows.length) {
  const resources = rows.map(r => r.details.resources as Record<string, number | null>);
  const successes = rows.filter(r => r.score === 1 && r.details.status === 'completed').length;
  const unknown = resources.filter(r => r.activations === null || r.activations === undefined).length;
  const activations = resources.reduce((n, r) => n + (r.activations ?? 0), 0);
  const tokens = resources.reduce((n, r) => n + (r.tokens ?? 0), 0);
  return { runs: rows.length, denominator, successes, successRate: successes / denominator,
    failures: rows.filter(r => r.score !== 1 && r.details.status !== 'partial').length,
    partials: rows.filter(r => r.details.status === 'partial').length,
    unknownAccounting: unknown, knownActivations: activations,
    activations: unknown ? null : activations, tokens,
    timeMs: rows.reduce((n, r) => n + r.latencyMs, 0),
    stepTimeMs: resources.reduce((n, r) => n + (r.stepTimeMs ?? 0), 0),
    modelCalls: resources.reduce((n, r) => n + (r.modelCalls ?? 0), 0),
    costUsd: resources.reduce((n, r) => n + (r.costUsd ?? 0), 0),
    successesPerActivation: unknown || !activations ? null : successes / activations,
    successesPerToken: tokens ? successes / tokens : null };
}
export interface RankedGraph { edges: CorpusEdge[]; summary: ReturnType<typeof totals> }
export function rank(a: RankedGraph, b: RankedGraph) {
  return b.summary.successRate - a.summary.successRate
    || (a.summary.activations ?? Infinity) - (b.summary.activations ?? Infinity)
    || a.summary.timeMs - b.summary.timeMs || lexical(edgeKey(a.edges), edgeKey(b.edges));
}
export async function searchDevelopment(score: (edges: CorpusEdge[], arm: string) => Promise<EvalResult[]>,
  clock = () => performance.now()) {
  const started = clock(), seen = new Set([edgeKey(corpusBaselineEdges)]);
  const baseline: RankedGraph = { edges: corpusBaselineEdges, summary: totals(await score(corpusBaselineEdges, 'baseline'), 9) };
  const graphs = [baseline], expanded = new Set<string>(), proposals: object[] = [];
  let generated = 0, candidates = 0, validationMs = 0;
  let stop = 'exhausted';
  outer: while (true) {
    const current = [...graphs].sort(rank).find(g => !expanded.has(edgeKey(g.edges)));
    if (!current) break;
    expanded.add(edgeKey(current.edges));
    for (const pair of allowedPairs) {
      if (candidates >= 32 || generated >= 1024 || clock() - started >= 600_000) {
        stop = candidates >= 32 ? 'candidate-cap' : generated >= 1024 ? 'proposal-cap' : 'wall-cap'; break outer;
      }
      const before = clock();
      const present = current.edges.some(e => compareEdge(e, pair) === 0);
      const edges = present ? current.edges.filter(e => compareEdge(e, pair) !== 0) : [...current.edges, pair];
      const key = edgeKey(edges);
      generated++;
      let disposition: string;
      if (seen.has(key)) disposition = 'duplicate';
      else { seen.add(key); disposition = valid(edges) ? 'valid' : 'invalid'; }
      validationMs += clock() - before;
      proposals.push({ from: edgeKey(current.edges), edges: key, disposition });
      if (disposition !== 'valid') continue;
      candidates++;
      graphs.push({ edges: JSON.parse(key), summary: totals(await score(JSON.parse(key), `candidate-${candidates}`), 9) });
    }
  }
  return { seed: 4592, randomDraws: 0, seedUse: 'Lexical generation and ranking require no random draws',
    winner: [...graphs].sort(rank)[0], graphs, generated, candidates, expanded: expanded.size,
    uniqueProposals: seen.size - 1, invalid: proposals.filter((p: any) => p.disposition === 'invalid').length,
    duplicates: proposals.filter((p: any) => p.disposition === 'duplicate').length,
    validationMs, elapsedMs: clock() - started, stop, proposals };
}

export function constructControls(winner: CorpusEdge[]) {
  const started = performance.now(), k = winner.length, rng = random(4593);
  const excluded = new Set([edgeKey(corpusBaselineEdges), edgeKey(winner)]);
  // Enumerate score-free support only after winner freeze; no task execution here.
  const support: string[] = [];
  for (let mask = 0; mask < 2 ** allowedPairs.length; mask++) {
    const edges = allowedPairs.filter((_, i) => mask & (1 << i));
    if (edges.length === k && valid(edges) && !excluded.has(edgeKey(edges))) support.push(edgeKey(edges));
  }
  const controls: CorpusEdge[][] = [], seen = new Set<string>(), proposals: object[] = [];
  const rejections = { invalid: 0, excluded: 0, duplicate: 0 };
  let attempts = 0;
  while (attempts < 1024 && controls.length < 32 && controls.length < support.length) {
    attempts++;
    const edges = shuffle(allowedPairs, rng).slice(0, k), key = edgeKey(edges);
    const disposition = !valid(edges) ? 'invalid' : excluded.has(key) ? 'excluded' : seen.has(key) ? 'duplicate' : 'accepted';
    proposals.push({ edges: key, disposition });
    if (disposition === 'accepted') { seen.add(key); controls.push(JSON.parse(key)); }
    else rejections[disposition]++;
  }
  return { seed: 4593, edgeCount: k, baselineEdgeCount: corpusBaselineEdges.length, allowedPairs,
    support: support.sort(), supportSize: support.length, controls, attempts, rejections, proposals,
    exhausted: controls.length === support.length, elapsedMs: performance.now() - started,
    stop: controls.length === support.length ? 'exhausted' : attempts === 1024 ? 'attempt-cap' : 'control-cap' };
}
