// Exercise both sides of the asynchronous spawn/capture handoff with a real ENOENT.
import { spawn } from 'node:child_process';

export async function launchMissingWorker(options, { waitForClose = false } = {}) {
  await options.onDispatchCommit?.();
  const child = spawn('/nonexistent-aiwg-fixture-2915', [], { stdio: ['ignore', 'pipe', 'pipe'] });
  if (waitForClose) {
    // The isolation layer already observes spawn errors in production. Hold
    // its async return until close, forcing capture to consume retained status.
    child.once('error', () => {});
    await new Promise(resolve => child.once('close', resolve));
  }
  return { mode: 'degraded', child };
}
