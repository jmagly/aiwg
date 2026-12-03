// Engineering-only adapter checks use separate corpora; study cases are inspected, never executed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as snapshot from '../../../src/artifacts/corpus-tools/snapshot.js';
import { authorCorpusCase } from '../../../tools/eval/src/corpus-cases.js';
import { checkCorpusOutcome } from '../../../tools/eval/src/corpus-checks.js';
import { corpusBaselineEdges, corpusGraph, executeCorpusFixture, validateCorpusEdges } from '../../../tools/eval/src/corpus-flow.js';
import { loadCorpusDataset, corpusSplit } from '../../../tools/eval/src/corpus-bindings.js';
import { AiwgEvalRunner } from '../../../tools/eval/src/runner.js';
import { digest, hash, pinnedFile } from '../../../tools/eval/src/pilot-files.js';

const fixture = () => authorCorpusCase({ id: 'engineering-only', size: 4, offset: 800, shape: 'star', previous: true });
const scratch: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(scratch.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('corpus snapshot fixture adapter (engineering, not study scoring)', () => {
  it('anchors independent expectations to hand-calculated star metrics', () => {
    const expected = fixture().task.expected.metrics as any;
    expect(expected.dimensions.papers).toBe(4);
    expect(expected.topology).toMatchObject({ edges: 3, density: 0.25, averageDegree: 0.75, isolatedNodes: 0 });
    expect(expected.degreeDistribution).toMatchObject({ '1-2': 3, '3-5': 1 });
    expect(expected.gradeDistribution).toMatchObject({ A: 1, 'A-': 1, B: 1 });
    expect(expected.gradeOffVocabulary).toBe(1);
    expect(expected.delta.values[0]).toEqual({ metric: 'papers', previous: 6, current: 4, delta: -2 });
  });

  it('matches independent arithmetic and rendered delta checks deterministically', async () => {
    vi.stubEnv('AIWG_CORPUS_ROOT', '');
    const network = vi.fn(() => { throw new Error('Network forbidden'); });
    vi.stubGlobal('fetch', network);
    const first = await executeCorpusFixture(fixture(), corpusBaselineEdges);
    const second = await executeCorpusFixture(fixture(), corpusBaselineEdges);
    expect(first.score, JSON.stringify(first.details)).toBe(1);
    expect(second.score).toBe(1);
    expect(first.modelResponse).toBe(second.modelResponse);
    expect(first.details.metrics).toEqual(second.details.metrics);
    expect(first.details.status).toBe('completed');
    expect(first.details.attempts).toHaveLength(4);
    expect(first.details.resources).toMatchObject({ activations: 4, modelCalls: 0, tokens: 0, costUsd: 0 });
    expect((first.details.resources as any).timeMs).toBeGreaterThan(0);
    expect(network).not.toHaveBeenCalled();
  });

  it('executes edge additions using fixed producer inputs and preserved verifier', async () => {
    vi.stubEnv('AIWG_CORPUS_ROOT', '');
    const edges = [...corpusBaselineEdges, ['resolve-corpus', 'verify-snapshot'] as [string, string]];
    const graph = await corpusGraph(edges);
    expect(graph.spec.nodes[3].dependsOn).toEqual(['render-output', 'resolve-corpus']);
    expect(graph.spec.nodes[3].inputs[0].from).toBe('render-output.report');
    const result = await executeCorpusFixture(fixture(), edges);
    expect(result.score).toBe(1);
    expect(result.details.attempts).toHaveLength(4);
  });

  it('rejects cycles, missing dependencies, duplicate edges and unknown nodes before execution', () => {
    expect(() => validateCorpusEdges([...corpusBaselineEdges, ['verify-snapshot', 'resolve-corpus']])).toThrow(/DAG/);
    expect(() => validateCorpusEdges(corpusBaselineEdges.slice(1))).toThrow(/dependency/);
    expect(() => validateCorpusEdges([...corpusBaselineEdges, corpusBaselineEdges[0]])).toThrow(/identity/);
    expect(() => validateCorpusEdges([...corpusBaselineEdges, ['unknown', 'verify-snapshot']])).toThrow(/identity/);
  });

  it('charges failed rendering and stops before the verifier', async () => {
    vi.stubEnv('AIWG_CORPUS_ROOT', '');
    vi.spyOn(snapshot, 'renderSnapshot').mockImplementation(() => { throw new Error('render fault'); });
    const result = await executeCorpusFixture(fixture(), corpusBaselineEdges);
    expect(result.score).toBe(0);
    expect(result.details.status).toBe('failed');
    const attempts = result.details.attempts as any[];
    expect(attempts.map(a => a.node)).toEqual(['resolve-corpus', 'compute-metrics', 'render-output']);
    expect(attempts[2]).toMatchObject({ status: 'failed' });
    expect(attempts[2].timeMs).toBeGreaterThan(0);
    expect((result.details.resources as any).activations).toBe(3);
    expect((result.details.resources as any).timeMs).toBeGreaterThan(0);
  });

  it('retains failed resolution and missing-corpus costs', async () => {
    vi.stubEnv('AIWG_CORPUS_ROOT', '/outside-fixture');
    const escaped = await executeCorpusFixture(fixture(), corpusBaselineEdges);
    expect(escaped.details.status).toBe('failed');
    expect(escaped.details.attempts).toHaveLength(1);
    vi.stubEnv('AIWG_CORPUS_ROOT', '');
    const input = fixture();
    input.files = {};
    const missing = await executeCorpusFixture(input, corpusBaselineEdges);
    expect(missing.details.status).toBe('failed');
    expect(missing.details.attempts).toHaveLength(2);
    expect((missing.details.resources as any).timeMs).toBeGreaterThan(0);
  });

  it('records verifier rejection as a charged failure', async () => {
    vi.stubEnv('AIWG_CORPUS_ROOT', '');
    vi.spyOn(snapshot, 'runSnapshot').mockReturnValue({ content: '{"flow":"wrong","status":"skipped"}', outPath: null, metrics: null });
    const result = await executeCorpusFixture(fixture(), corpusBaselineEdges);
    expect(result.score).toBe(0);
    expect(result.details.status).toBe('failed');
    expect(result.details.attempts).toHaveLength(4);
    expect((result.details.attempts as any[])[3]).toMatchObject({ node: 'verify-snapshot', status: 'failed' });
    expect((result.details.resources as any).stepTimeMs).toBeGreaterThan(0);
  });

  it('retains over-budget attempt costs and scores partial runs zero', async () => {
    vi.stubEnv('AIWG_CORPUS_ROOT', '');
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => { clock += 2100; return clock; });
    const result = await executeCorpusFixture(fixture(), corpusBaselineEdges);
    expect(result.score).toBe(0);
    expect(result.details.status).toBe('partial');
    expect((result.details.resources as any).timeMs).toBeGreaterThan(2000);
    expect((result.details.attempts as any[])[0].timeMs).toBeGreaterThan(2000);
  });

  it('detects numeric output corruption independently of command verification', async () => {
    vi.stubEnv('AIWG_CORPUS_ROOT', '');
    const input = fixture();
    const result = await executeCorpusFixture(input, corpusBaselineEdges);
    expect(checkCorpusOutcome(input.task, result.details.metrics, result.modelResponse, true).passed).toBe(true);
    const corrupted = structuredClone(result.details.metrics) as any;
    corrupted.topology.edges++;
    expect(checkCorpusOutcome(input.task, corrupted, result.modelResponse, true).passed).toBe(false);
    expect(checkCorpusOutcome(input.task, result.details.metrics, result.modelResponse.replace('| Papers | 4 |', '| Papers | 5 |'), true).passed).toBe(false);
    expect(checkCorpusOutcome(input.task, result.details.metrics, result.modelResponse, false).passed).toBe(false);
  });

  it.each(['empty', 'chain', 'ring', 'complete', 'pairs'] as const)('checks a separate %s engineering corpus', async shape => {
    vi.stubEnv('AIWG_CORPUS_ROOT', '');
    const input = authorCorpusCase({ id: `engineering-${shape}`, size: 3, offset: 700, shape, previous: false,
      missingSidecars: shape === 'empty', legacyPdfs: true });
    const result = await executeCorpusFixture(input, corpusBaselineEdges);
    expect(result.score, JSON.stringify(result.details)).toBe(1);
  });

  it('uses the runner entry and isolated watchdog adapter without a model', async () => {
    vi.stubEnv('AIWG_CORPUS_ROOT', '/outside-fixture');
    vi.stubEnv('AIWG_ARTIFACTS_PATH', '/outside-fixture');
    const result = await AiwgEvalRunner.runOfflineCorpusCase(fixture(), corpusBaselineEdges);
    expect(result.details.status).toMatch(/completed|partial/);
    expect(result.details.attempts).toHaveLength(4);
    expect((result.details.resources as any).modelCalls).toBe(0);
    expect(result.latencyMs).toBe((result.details.resources as any).timeMs);
  });

  it('retains watchdog cost on an interrupted child', async () => {
    const realTimeout = globalThis.setTimeout;
    vi.stubGlobal('setTimeout', (fn: () => void, ms: number) => realTimeout(fn, ms === 60_000 ? 1 : ms));
    const result = await AiwgEvalRunner.runOfflineCorpusCase(fixture(), corpusBaselineEdges);
    expect(result.score).toBe(0);
    expect(result.details.status).toBe('partial');
    expect(result.details.incomplete_step_accounting).toBe(true);
    expect((result.details.resources as any).activations).toBeNull();
    expect(result.latencyMs).toBeGreaterThan(0);
  });

  it('binds 24 unique authored groups and the 9/15 split without executing them', async () => {
    const dataset = await loadCorpusDataset(process.cwd(), 'tools/eval/datasets/corpus-snapshot.json', 'finished-study');
    expect(dataset.cases).toHaveLength(24);
    expect(dataset.cases.filter(c => c.split === 'dev')).toHaveLength(9);
    expect(dataset.cases.filter(c => c.split === 'held-out')).toHaveLength(15);
    expect(corpusSplit(dataset.cases.map(c => c.id))).toEqual(corpusSplit(dataset.cases.map(c => c.id).reverse()));
    const root = await mkdtemp(path.join(tmpdir(), 'aiwg-corpus-binding-'));
    scratch.push(root);
    const changed = JSON.parse(await readFile('tools/eval/datasets/corpus-snapshot.json', 'utf8'));
    changed.cases[0].split = 'tampered';
    const filename = path.join(root, 'manifest.json');
    await writeFile(filename, JSON.stringify(changed));
    await expect(loadCorpusDataset(process.cwd(), filename)).rejects.toThrow(/commitment/);
  });
});

describe('corpus source pin verification', () => {
  // Recorded phase-C execution, not the preregistration baseline (execution notes line 120).
  const commit = 'a432dc5ee783c36a52dc8b981eeead6a6bb3d09e';
  const ref = 'src/artifacts/corpus-tools/snapshot.ts';
  const pin = { ref, digest: 'sha256:50f644b5cd46b775e052e7456d5d6e9e12e5291bd05dd2f33cf7cbcabfab68c0' };

  it('reads the recorded blob even when the working-tree file has changed', async () => {
    const bytes = await pinnedFile(process.cwd(), pin, commit);
    expect(hash(bytes)).toBe(pin.digest);
    expect(bytes.toString()).toContain('.filter((f) => f !== `corpus-snapshot-${date}.md`)');
  });

  it('fails closed for an unknown commit and explains CI fetch depth', async () => {
    await expect(pinnedFile(process.cwd(), pin, '0'.repeat(40)))
      .rejects.toThrow(/commit.*unavailable.*fetch-depth: 0/);
  });

  it('fails closed for a wrong historical digest', async () => {
    await expect(pinnedFile(process.cwd(), { ...pin, digest: hash(Buffer.from('wrong')) }, commit))
      .rejects.toThrow(/digest mismatch/);
  });

  it('fails closed for a missing historical blob even if that file exists today', async () => {
    const root = await mkdtemp(path.join(process.cwd(), '.corpus-pin-test-'));
    scratch.push(root);
    // The repository root is real, but this relative ref is untracked and absent at the commit.
    const filename = path.join(root, 'new-source.ts');
    await writeFile(filename, 'new source');
    await expect(pinnedFile(process.cwd(), { ref: path.relative(process.cwd(), filename), digest: hash(Buffer.from('new source')) }, commit))
      .rejects.toThrow(/missing blob/);
  });

  it('keeps newly authored or unfinished manifests bound to working-tree bytes', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aiwg-corpus-new-study-'));
    scratch.push(root);
    const dataset = JSON.parse(await readFile('tools/eval/datasets/corpus-snapshot.json', 'utf8'));
    dataset.flow = { ref: 'flow.yaml', digest: hash(Buffer.from('flow')) };
    dataset.sources = [{ ref: 'source.ts', digest: hash(Buffer.from('original')) }];
    const { commitment: _old, ...content } = dataset;
    dataset.commitment = digest(content);
    const manifest = path.join(root, 'manifest.json');
    await writeFile(manifest, JSON.stringify(dataset));
    await writeFile(path.join(root, 'flow.yaml'), 'flow');
    await writeFile(path.join(root, 'source.ts'), 'changed');
    await expect(loadCorpusDataset(root, manifest)).rejects.toThrow(/digest mismatch: source.ts/);
    await expect(loadCorpusDataset(root, manifest, 'finished-study')).rejects.toThrow(/finished study manifest/);
    await rm(path.join(root, 'source.ts'));
    await expect(loadCorpusDataset(root, manifest)).rejects.toThrow(/ENOENT/);
  });
});
