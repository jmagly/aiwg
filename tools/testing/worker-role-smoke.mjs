#!/usr/bin/env node
// Conductor-only smoke: resolve the signed assignment through the existing gate,
// then optionally execute the exact handoff. Default mode never calls a model.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.includes('--help') || args.length === 0) {
  console.log('Usage: node tools/testing/worker-role-smoke.mjs [--execute] <models resolve flags>\n'
    + 'Supply --role, --task, --group, --brief, --workdir, --final-output, --role-bundle, --agent, --repo, --environment.\n'
    + 'Run once per vendor group. Default: resolve only. --execute can incur vendor charges.\n'
    + 'A refused role is printed with its reason and exits nonzero. No flags bypass qualification.');
} else {
  const execute = args.includes('--execute');
  const forwarded = args.filter(arg => arg !== '--execute');
  if (forwarded.some(arg => arg === '--format' || arg.startsWith('--format='))) throw new Error('Smoke owns --format');
  if (!forwarded.includes('--role-bundle')) throw new Error('Smoke requires --role-bundle');
  const run = (command, argv, timeoutMs, capture = false) => new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', detached: true });
    let output = '', bytes = 0;
    const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ } };
    const timer = setTimeout(() => { stop(); reject(new Error('Smoke timeout')); }, timeoutMs);
    if (capture) child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) { stop(); reject(new Error('Smoke output limit')); }
      else output += chunk;
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code: code ?? 1, output }); });
  });
  const resolved = await run(process.execPath, [fileURLToPath(new URL('../../bin/aiwg.mjs', import.meta.url)),
    'models', 'resolve', ...forwarded, '--format', 'json'], 60_000, true);
  process.stdout.write(resolved.output);
  process.exitCode = resolved.code;
  if (resolved.code === 0 && execute) {
    const plan = JSON.parse(resolved.output);
    const invocation = plan.invocation;
    if (invocation?.readiness !== 'launchable' || !invocation.accessRole || !invocation.shellCommand) {
      throw new Error('Signed role has no launchable shell handoff');
    }
    const launched = await run('/bin/bash', ['-c', invocation.shellCommand],
      Math.min((invocation.health?.hardTimeoutSeconds ?? 1800) * 1000, 1_800_000));
    process.exitCode = launched.code;
  }
}
