// Bind the shipped corpus playbook to the existing FlowGraph fixture runtime and real local functions.
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
// @ts-expect-error Existing FlowGraph runtime is untyped ESM.
import { executeFlowGraph } from '../../../agentic/code/addons/composition-engine/lib/runtime.mjs';
import { resolveCorpusRoot } from '../../../src/artifacts/corpus-views/build.js';
import { computeSnapshot, renderSnapshot, runSnapshot, SNAPSHOT_FLOW_PATH } from '../../../src/artifacts/corpus-tools/snapshot.js';
import type { SnapshotMetrics } from '../../../src/artifacts/corpus-tools/snapshot.js';
import type { EvalResult } from './models/types.js';
import type { CorpusCase } from './corpus-cases.js';
import { checkCorpusOutcome } from './corpus-checks.js';

export const corpusNodes = ['resolve-corpus', 'compute-metrics', 'render-output', 'verify-snapshot'] as const;
export type CorpusEdge = [string, string];
export const corpusBaselineEdges: CorpusEdge[] = corpusNodes.slice(1).map((id, i) => [corpusNodes[i], id]);
const repo = new URL('../../../', import.meta.url);

export function validateCorpusEdges(edges: CorpusEdge[]): void {
  const seen = new Set<string>();
  const reachable = (a: string, b: string, visited = new Set<string>()): boolean => {
    if (visited.has(a)) return false;
    visited.add(a);
    return edges.some(([from, to]) => from === a && (to === b || reachable(to, b, visited)));
  };
  for (const [a, b] of edges) {
    if (!(corpusNodes as readonly string[]).includes(a) || !(corpusNodes as readonly string[]).includes(b)
      || a === b || seen.has(`${a}:${b}`)) throw new Error('Invalid corpus edge identity');
    seen.add(`${a}:${b}`);
    if (reachable(b, a)) throw new Error('Corpus topology requires a DAG');
  }
  for (const [a, b] of corpusBaselineEdges) if (!reachable(a, b)) throw new Error(`Required dependency: ${a} -> ${b}`);
}

export async function corpusGraph(edges: CorpusEdge[]) {
  validateCorpusEdges(edges);
  const playbook: any = yaml.load(await readFile(new URL(SNAPSHOT_FLOW_PATH, repo), 'utf8'));
  const capabilities = ['corpus-snapshot-resolve-corpus', 'corpus-snapshot-compute-metrics',
    'corpus-snapshot-render-output', 'corpus-snapshot-verify'];
  if (JSON.stringify(playbook.spec.steps.map((s: any) => [s.id, s.capability, s.depends_on ?? []]))
    !== JSON.stringify(corpusNodes.map((id, i) => [id, capabilities[i], i ? [corpusNodes[i - 1]] : []]))) {
    throw new Error('Shipped corpus playbook binding changed');
  }
  // FlowGraph identifiers are kebab-case; this is a lossless transport spelling of corpusRoot.
  const names = ['corpus-root', 'metrics', 'report', 'verification'];
  const schemas = [{ type: 'string' }, { type: 'object' }, { type: 'string' }, { type: 'object' }];
  const refs = corpusNodes.map((_, i) => `aiwg:function:461200000000000${i}`);
  return {
    apiVersion: 'flow.aiwg.io/v1alpha1', kind: 'FlowGraph', metadata: { name: 'corpus-snapshot' },
    spec: { entry: [corpusNodes[0]], candidates: refs.map(id => ({ id, kind: 'function' })),
      state: { fields: [] }, permissions: [], capabilities: [],
      // Legacy schema requires a positive ceiling; actual spend/calls are always zero.
      ceilings: { activations: 8, tokens: 12000, costUsd: Number.EPSILON, timeMs: 2000, concurrency: 1 },
      nodes: corpusNodes.map((id, i) => ({ id, kind: 'function', ref: refs[i], deterministic: true,
        dependsOn: edges.filter(([, to]) => to === id).map(([from]) => from).sort(),
        inputs: i ? [{ name: names[i - 1], from: `${corpusNodes[i - 1]}.${names[i - 1]}`, schema: schemas[i - 1] }] : [],
        outputs: [{ name: names[i], schema: schemas[i] }], capabilities: [], permissions: [], sideEffectMode: 'none' })),
      routes: [...edges].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))).map(([from, to]) => ({ id: `${from}-to-${to}`, from, to })),
      joins: [], failure: { onNodeFailure: 'fail', maxFailures: 0 },
      output: { mode: 'final-only', from: 'verify-snapshot.verification', schema: { type: 'object' } },
      trace: { level: 'metadata', redact: [] },
    },
  };
}

export interface CorpusAttempt { node: string; status: 'completed' | 'failed'; timeMs: number }

export async function executeCorpusFixture(fixture: CorpusCase, edges: CorpusEdge[]): Promise<EvalResult> {
  const graph = await corpusGraph(edges); // Invalid proposals are not task executions.
  const started = performance.now();
  const attempts: CorpusAttempt[] = [];
  let root: string | undefined;
  let metrics: SnapshotMetrics | undefined;
  let report = '', verified = false, runtime: any, failure: string | undefined;
  try {
    root = await mkdtemp(path.join(tmpdir(), 'aiwg-eval-corpus-'));
    for (const [relative, content] of Object.entries(fixture.files)) {
      if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) throw new Error('Corpus fixture path escapes root');
      const target = path.join(root, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    const empty = path.join(root, 'empty-project');
    await mkdir(empty);
    runtime = await executeFlowGraph(graph, {
      runId: 'offline-corpus', adapterId: 'offline-corpus-v1',
      invokeNode: async ({ node, inputs }: any) => {
        const entry: CorpusAttempt = { node: node.id, status: 'failed', timeMs: 0 };
        const before = performance.now();
        attempts.push(entry);
        try {
          let outputs: Record<string, unknown>;
          if (node.id === 'resolve-corpus') {
            const resolved = await resolveCorpusRoot(root!);
            if (resolved !== root) throw new Error('Corpus root escaped isolated fixture');
            outputs = { 'corpus-root': resolved };
          } else if (node.id === 'compute-metrics') {
            if (inputs['corpus-root'] !== root) throw new Error('Missing resolved corpus input');
            metrics = computeSnapshot(inputs['corpus-root'], { date: fixture.date }) ?? undefined;
            if (!metrics) throw new Error('No research corpus found');
            outputs = { metrics };
          } else if (node.id === 'render-output') {
            if (!inputs.metrics) throw new Error('Missing metrics input');
            report = renderSnapshot(inputs.metrics, { date: fixture.date, format: 'full' });
            outputs = { report };
          } else {
            if (typeof inputs.report !== 'string') throw new Error('Missing report input');
            // These are the same local functions invoked by `aiwg corpus snapshot`.
            const json = runSnapshot(root!, { date: fixture.date, format: 'json' });
            const noop = runSnapshot(empty, { date: fixture.date, format: 'json' });
            verified = JSON.parse(json.content).flow === SNAPSHOT_FLOW_PATH
              && JSON.parse(noop.content).status === 'skipped';
            if (!verified) throw new Error('Shipped snapshot verification failed');
            outputs = { verification: { passed: true, report: inputs.report } };
          }
          entry.status = 'completed';
          return { outputs, usage: { tokens: 0, costUsd: 0, timeMs: performance.now() - before } };
        } finally {
          // Own ledger retains failed/over-budget attempts the legacy runtime does not charge.
          entry.timeMs = performance.now() - before;
        }
      },
    });
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
  }
  const latencyMs = performance.now() - started;
  const overBudget = latencyMs > 2000 || attempts.length > 8;
  const status = overBudget ? 'partial' : !failure && runtime?.status === 'completed' ? 'completed' : 'failed';
  const check = checkCorpusOutcome(fixture.task, metrics, report, verified);
  return { testCaseId: fixture.task.id, dimension: fixture.task.dimension, score: status === 'completed' && check.passed ? 1 : 0,
    maxScore: 1, latencyMs, modelResponse: report,
    details: { status, check, failure: failure ?? runtime?.terminal ?? null, attempts,
      metrics: metrics ? { ...metrics, corpusRoot: '<fixture-root>' } : null,
      resources: { activations: attempts.length, tokens: 0, costUsd: 0, timeMs: latencyMs,
        stepTimeMs: attempts.reduce((sum, a) => sum + a.timeMs, 0), modelCalls: 0 },
      resource_source: 'measured-local', flow_evidence: runtime?.evidence ?? null, trace: runtime?.trace ?? [] } };
}
