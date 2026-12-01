// Synthetic observations exercise study mechanics without executing any registered study case.
import { describe, expect, it } from 'vitest';
import { corpusBaselineEdges, type CorpusEdge } from '../../../tools/eval/src/corpus-flow.js';
import { allowedPairs, constructControls, edgeKey, rank, searchDevelopment, totals, valid } from '../../../tools/eval/src/topology-search.js';
import { analyzeHeldOut, type StudyRow } from '../../../tools/eval/src/topology-analysis.js';
import type { EvalResult } from '../../../tools/eval/src/models/types.js';

function observation(score = 1, activations: number | null = 4, timeMs = 10): EvalResult {
  return { testCaseId: 'synthetic', dimension: 'context-handling', score, maxScore: 1, latencyMs: timeMs, modelResponse: '',
    details: { status: 'completed', attempts: [{ node: 'verify-snapshot', status: 'completed' }],
      resources: { activations, tokens: 0, modelCalls: 0, costUsd: 0, timeMs } } };
}
const full = (): CorpusEdge[] => [
  ...corpusBaselineEdges, ['resolve-corpus', 'render-output'], ['resolve-corpus', 'verify-snapshot'],
  ['compute-metrics', 'verify-snapshot'],
];

describe('preregistered topology study mechanics (synthetic observations)', () => {
  it('exhausts exactly eight graphs, beginning with baseline neighbours and never rescoring', async () => {
    const calls: string[] = [];
    const result = await searchDevelopment(async edges => {
      calls.push(edgeKey(edges));
      return Array.from({ length: 9 }, () => observation());
    });
    expect(result.graphs).toHaveLength(8);
    expect(result.candidates).toBe(7);
    expect(result.expanded).toBe(8);
    expect(result.generated).toBe(96);
    expect(result.stop).toBe('exhausted');
    expect(new Set(calls).size).toBe(8);
    expect(calls[0]).toBe(edgeKey(corpusBaselineEdges));
    expect(JSON.parse(calls[1])).toHaveLength(4);
    expect(result.graphs.every(g => valid(g.edges))).toBe(true);
    expect(result.generated).toBe(result.invalid + result.duplicates + result.candidates);
    expect(allowedPairs).toHaveLength(12);
    expect(allowedPairs).toEqual([...allowedPairs].sort(([a, b], [c, d]) => a < c ? -1 : a > c ? 1 : b < d ? -1 : b > d ? 1 : 0));
  });

  it('ranks success, attempted activations, measured time, then canonical edge list', () => {
    const graph = (score: number, activations: number | null, time: number, edges = full()) => ({ edges, summary: totals([observation(score, activations, time)]) });
    expect(rank(graph(1, 8, 20), graph(0, 1, 1))).toBeLessThan(0);
    expect(rank(graph(1, 4, 20), graph(1, 5, 1))).toBeLessThan(0);
    expect(rank(graph(1, 4, 1), graph(1, 4, 2))).toBeLessThan(0);
    expect(rank(graph(1, null, 1), graph(1, 4, 20))).toBeGreaterThan(0);
    const a = graph(1, 4, 1), b = graph(1, 4, 1, corpusBaselineEdges);
    expect(Math.sign(rank(a, b))).toBe(edgeKey(a.edges) < edgeKey(b.edges) ? -1 : 1);
  });

  it('keeps failed/partial observations and unknown crash accounting in denominators and costs', () => {
    const failed = observation(0, 2, 15); failed.details.status = 'failed';
    const partial = observation(0, null, 2001); partial.details.status = 'partial';
    const summary = totals([observation(), failed, partial], 9);
    expect(summary).toMatchObject({ runs: 3, denominator: 9, successes: 1, successRate: 1 / 9,
      failures: 1, partials: 1, unknownAccounting: 1, activations: null, knownActivations: 6,
      timeMs: 2026, successesPerActivation: null, successesPerToken: null });
  });

  it('stops on the frozen wall cap without padding or rerunning', async () => {
    let now = 0;
    const result = await searchDevelopment(async () => { now = 600_001; return [observation()]; }, () => now);
    expect(result.stop).toBe('wall-cap');
    expect(result.candidates).toBe(0);
    expect(result.generated).toBe(0);
  });

  it('freezes score-blind seed-4593 controls with validity, exclusions and rejection accounting', () => {
    const winner: CorpusEdge[] = [...corpusBaselineEdges, ['resolve-corpus', 'render-output']];
    const a = constructControls(winner), b = constructControls(winner);
    expect(a.supportSize).toBe(2);
    expect(a.exhausted).toBe(true);
    expect(a.controls).toEqual(b.controls);
    expect(a.proposals).toEqual(b.proposals);
    expect(a.attempts).toBeLessThanOrEqual(1024);
    expect(a.attempts).toBe(a.controls.length + Object.values(a.rejections).reduce((n, x) => n + x, 0));
    expect(new Set(a.controls.map(edgeKey)).size).toBe(a.controls.length);
    for (const edges of a.controls) {
      expect(edges).toHaveLength(winner.length);
      expect(valid(edges)).toBe(true);
      expect(edgeKey(edges)).not.toBe(edgeKey(winner));
      expect(edgeKey(edges)).not.toBe(edgeKey(corpusBaselineEdges));
    }
    expect(constructControls(full())).toMatchObject({ attempts: 0, supportSize: 0, controls: [], exhausted: true });
    expect(constructControls(corpusBaselineEdges)).toMatchObject({ attempts: 0, supportSize: 0, controls: [], exhausted: true });
  });

  it('uses paired case resampling and requires both controls, safety and per-case costs for go', () => {
    const groups = ['s1', 's2', 's3'];
    const rows: StudyRow[] = groups.flatMap(group => ['baseline', 'winner', 'random-1'].map(arm => ({
      group, arm, result: observation(arm === 'winner' ? 1 : 0),
    })));
    const gain = analyzeHeldOut(rows, groups, ['random-1']);
    expect(gain.baseline).toEqual({ estimate: 1, lower: 1, upper: 1 });
    expect(gain.randomControl).toEqual(gain.baseline);
    expect(gain.decision).toBe('go');
    const tied = rows.map(r => ({ ...r, result: observation() }));
    expect(analyzeHeldOut(tied, groups, ['random-1']).baseline).toEqual({ estimate: 0, lower: 0, upper: 0 });
    expect(analyzeHeldOut(tied, groups, ['random-1']).decision).toBe('no-go');
    expect(analyzeHeldOut(rows.filter(r => r.arm !== 'random-1'), groups, []).decision).toBe('no-go');
    rows[1].result.details.attempts = [];
    expect(analyzeHeldOut(rows, groups, ['random-1']).decision).toBe('no-go');
    rows[1].result = observation(1, 5);
    expect(analyzeHeldOut(rows, groups, ['random-1']).decision).toBe('no-go');
    expect(() => analyzeHeldOut(rows.slice(1), groups, ['random-1'])).toThrow('Incomplete');
    expect(() => analyzeHeldOut([...rows, rows[0]], groups, ['random-1'])).toThrow('Incomplete');
  });
});
