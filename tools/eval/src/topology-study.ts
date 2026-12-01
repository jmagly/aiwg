// One-shot offline phase-C orchestration: verify, search, freeze winner, freeze controls, score once.
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCorpusDataset } from './corpus-bindings.js';
import type { CorpusCase } from './corpus-cases.js';
import { corpusBaselineEdges, type CorpusEdge } from './corpus-flow.js';
import { hash, digest } from './pilot-files.js';
import { AiwgEvalRunner } from './runner.js';
import { constructControls, searchDevelopment, totals } from './topology-search.js';
import { analyzeHeldOut, type StudyRow } from './topology-analysis.js';
import type { EvalResult } from './models/types.js';

export const planDigest = 'sha256:a00da55ef81f976f7f860e6531aa40a385f1232db4a8a599ea7a86ad9fc9c10b';
export async function runTopologyStudy(root: string) {
  const started = performance.now(), plan = 'tools/eval/docs/topology-search-4612-plan-r2.md';
  if (hash(await readFile(path.join(root, plan))) !== planDigest) throw new Error('Frozen revision-2 plan digest mismatch');
  const manifest = 'tools/eval/datasets/corpus-snapshot.json';
  if (hash(await readFile(path.join(root, manifest))) !== 'sha256:38042da474ce4034024a7fc51d36dfe23566764ab2bc44e77e1b6ff903670dc9') throw new Error('Frozen manifest digest mismatch');
  const dataset = await loadCorpusDataset(root, path.join(root, manifest));
  const bindingMs = performance.now() - started;
  const output = path.join(root, 'tools/eval/datasets/topology-search-4612-results');
  await mkdir(output); // Refuse to overwrite or rerun any previous study attempt.
  const save = async (name: string, value: unknown) => writeFile(path.join(output, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  await save('bindings.json', { verifiedAt: new Date().toISOString(), plan, planDigest, manifest, dataset, bindingMs });
  const allRows: { phase: string; arm: string; group: string; result: EvalResult }[] = [];
  const attempted = new Set<string>();
  async function score(phase: string, arm: string, group: string, edges: CorpusEdge[]) {
    const key = `${phase}:${arm}:${group}`;
    if (attempted.has(key)) throw new Error('Duplicate study attempt');
    attempted.add(key);
    const binding = dataset.cases.find(c => c.id === group)!;
    const fixture: CorpusCase = JSON.parse(await readFile(path.join(root, binding.source.ref), 'utf8'));
    const before = performance.now();
    await appendFile(path.join(output, 'attempts.jsonl'), JSON.stringify({ phase, arm, group, edges, startedAt: new Date().toISOString() }) + '\n');
    let result: EvalResult;
    try { result = await AiwgEvalRunner.runOfflineCorpusCase(fixture, edges); }
    catch (error) {
      const latencyMs = performance.now() - before;
      result = { testCaseId: group, dimension: fixture.task.dimension, score: 0, maxScore: 1, latencyMs, modelResponse: '',
        details: { status: 'failed', failure: String(error), incomplete_step_accounting: true,
          resources: { activations: null, tokens: 0, modelCalls: 0, costUsd: 0, timeMs: latencyMs } } };
    }
    const row = { phase, arm, group, result };
    allRows.push(row);
    await appendFile(path.join(output, `${phase}.jsonl`), JSON.stringify(row) + '\n');
    console.log(`${phase} ${arm} ${group}: ${result.details.status}, score=${result.score}, ms=${result.latencyMs.toFixed(2)}`);
    return result;
  }
  const dev = dataset.cases.filter(c => c.split === 'dev').map(c => c.id);
  const search = await searchDevelopment(async (edges, arm) => {
    const rows: EvalResult[] = [];
    for (const group of dev) rows.push(await score('development', arm, group, edges));
    return rows;
  });
  await save('search.json', search);
  const winner = { frozenAt: new Date().toISOString(), ...search.winner, graphDigest: digest(search.winner.edges) };
  await save('winner.json', winner);
  const controls = { ...constructControls(winner.edges), frozenAt: new Date().toISOString() };
  await save('controls.json', controls);
  const heldStarted = performance.now(), heldRows: StudyRow[] = [];
  const arms = [{ arm: 'baseline', edges: corpusBaselineEdges }, { arm: 'winner', edges: winner.edges },
    ...controls.controls.map((edges, i) => ({ arm: `random-${i + 1}`, edges }))];
  const held = dataset.cases.filter(c => c.split === 'held-out').map(c => c.id);
  for (const group of held) for (const { arm, edges } of arms) heldRows.push({ arm, group, result: await score('held-out', arm, group, edges) });
  const heldOutMs = performance.now() - heldStarted, analysisStarted = performance.now();
  const analysis = analyzeHeldOut(heldRows, held, arms.slice(2).map(a => a.arm));
  await save('analysis.json', analysis);
  await save('costs.json', { bindingMs, searchMs: search.elapsedMs, generationValidationMs: search.validationMs,
    development: totals(allRows.filter(r => r.phase === 'development').map(r => r.result)),
    controlConstructionMs: controls.elapsedMs, heldOutMs, heldOut: analysis.total,
    analysisMs: performance.now() - analysisStarted, elapsedMs: performance.now() - started,
    total: totals(allRows.map(r => r.result)), authoringInspectionEffort: 'unmeasured' });
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runTopologyStudy(fileURLToPath(new URL('../../../', import.meta.url)));
}
