#!/usr/bin/env node
// Bound stdin/runtime work and send all hook failures to Claude's own approval prompt.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Worker } = require('node:worker_threads');
const ask = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask',
  permissionDecisionReason: 'AIWG authorization could not be checked. Review this tool call.' } };
// Fixed texts only: runtime output never reaches the prompt.
const review = { hookSpecificOutput: { ...ask.hookSpecificOutput,
  permissionDecisionReason: 'AIWG requires human review for this tool call.' } };
let worker, finished = false;
function finish(result = ask) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  if (worker) void worker.terminate();
  if (result === undefined || result === null) process.exit(0);
  process.stdout.write(JSON.stringify(result) + '\n', () => process.exit(0));
}
// Stay below Claude's normal command-hook deadline. Covers stalled stdin/import/checks.
const timer = setTimeout(() => finish(), 4000);
process.stdout.on('error', () => process.exit(0));
function runtimeModule() {
  const roots = process.env.AIWG_ROOT ? [process.env.AIWG_ROOT] : [];
  if (!roots.length) for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    try { roots.push(path.dirname(path.dirname(fs.realpathSync(path.join(dir, 'aiwg'))))); }
    catch { /* No executable in this PATH entry. */ }
    // npm on Windows writes a shim instead of a link; the package sits beside it.
    roots.push(path.join(dir, 'node_modules', 'aiwg'));
  }
  for (const root of roots) {
    const file = path.join(root, 'dist/src/policy/session-tool-hook.js');
    if (fs.existsSync(file)) return pathToFileURL(file).href;
  }
  throw new Error('AIWG authorization runtime unavailable');
}
async function main() {
  const chunks = []; let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > 1024 * 1024) return finish();
    chunks.push(chunk);
  }
  const event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (typeof event?.hook_event_name !== 'string') return finish();
  if (event?.hook_event_name !== 'PreToolUse') return finish(null);
  worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const { sessionToolHook } = await import(workerData.url);
      parentPort.postMessage((await sessionToolHook(workerData.event)) ?? null);
    })().catch(() => process.exit(1));
  `, { eval: true, stdout: true, stderr: true, workerData: { url: runtimeModule(), event } });
  worker.on('message', result => {
    // Validate the wire boundary as well: no runtime response can grant permission.
    if (result === null) finish(null);
    else if (result?.hookSpecificOutput?.hookEventName === 'PreToolUse'
      && result.hookSpecificOutput.permissionDecision === 'ask') {
      finish(result.hookSpecificOutput.permissionDecisionReason === review.hookSpecificOutput.permissionDecisionReason ? review : ask);
    }
    else finish();
  });
  worker.on('error', () => finish());
  worker.on('exit', () => finish());
}
main().catch(() => finish());
