// Run the existing fixture adapter in an isolated local child with a 60-second watchdog.
import { spawn } from 'node:child_process';
import { signalChild } from '../../../src/process/signal-child.mjs';
import { fileURLToPath } from 'node:url';
import type { CorpusCase } from './corpus-cases.js';
import { validateCorpusEdges, type CorpusEdge } from './corpus-flow.js';
import { validateEvalContract } from './contracts.js';
import type { EvalResult } from './models/types.js';

export async function runOfflineCorpusCase(fixture: CorpusCase, edges: CorpusEdge[]): Promise<EvalResult> {
  validateEvalContract('TestCase', fixture.task);
  validateCorpusEdges(edges);
  const started = performance.now();
  const result = await new Promise<EvalResult>(resolve => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./corpus-worker.ts', import.meta.url))], {
      cwd: fileURLToPath(new URL('../../../', import.meta.url)),
      env: { ...process.env, AIWG_CORPUS_ROOT: '', AIWG_ARTIFACTS_PATH: '' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', timedOut = false;
    const watchdog = setTimeout(() => { timedOut = true; signalChild(child, 'SIGKILL'); }, 60_000);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', () => { /* close/error below retains failed invocation */ });
    const failed = (reason: string): EvalResult => ({ testCaseId: fixture.task.id, dimension: fixture.task.dimension,
      score: 0, maxScore: 1, modelResponse: '', latencyMs: performance.now() - started,
      details: { status: timedOut ? 'partial' : 'failed', failure: reason,
        resources: { activations: null, tokens: 0, costUsd: 0, modelCalls: 0, timeMs: performance.now() - started },
        resource_source: 'measured-local', incomplete_step_accounting: true } });
    child.on('error', error => { clearTimeout(watchdog); resolve(failed(error.message)); });
    child.on('close', code => {
      clearTimeout(watchdog);
      if (code !== 0 || timedOut) { resolve(failed(timedOut ? '60-second watchdog exceeded' : `Worker exit ${code}: ${stderr}`)); return; }
      try { resolve(JSON.parse(stdout)); } catch { resolve(failed('Malformed corpus worker result')); }
    });
    child.stdin.end(JSON.stringify({ fixture, edges }));
  });
  result.latencyMs = performance.now() - started;
  const resources = result.details.resources as Record<string, unknown>;
  resources.timeMs = result.latencyMs; // Includes isolation, materialization, scoring and cleanup.
  if (result.latencyMs > 2000) { result.details.status = 'partial'; result.score = 0; }
  validateEvalContract('EvalResult', result);
  return result;
}
