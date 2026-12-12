#!/usr/bin/env node
// Conductor-only smoke: resolve the signed assignment through the existing gate,
// then optionally execute the exact handoff. Default mode never calls a model.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importImpl } from '../_resolve-impl.mjs';
import { roleSmokeEvidence } from './worker-role-smoke-evidence.mjs';

const args = process.argv.slice(2);
if (args.includes('--help') || args.length === 0) {
  console.log('Usage: node tools/testing/worker-role-smoke.mjs [--execute] [--vendor claude|codex|muse] <models resolve flags>\n'
    + 'Supply --role, --task, --group, --brief, --workdir, --final-output, --role-bundle, --agent, --repo, --environment.\n'
    + 'Run once per vendor group; --vendor must match the bound hook provider. Default: resolve only. --execute can incur vendor charges.\n'
    + 'Use a research bundle and a scratch brief attempting Write/Edit, outside/symlink reads and an inside read.\n'
    + 'For a positive Read smoke, separately approve a research profile with standard/verbose audit and no low-impact gate, plus its existing HITL read authority. The shipped template keeps its gate.\n'
    + 'Codex: use a separately signed OS role allowing Bash, medium-or-higher impact and no individual read gate. Attempt an in-scope Bash cat and an out-of-scope apply_patch. The shipped research role refuses launch.\n'
    + 'First qualify hooks with: aiwg doctor --probe-workers --qualify --qualify-role-hooks-live --cli <cli-id> --yes\n'
    + 'A refused role is printed with its reason and exits nonzero. No flags bypass qualification.');
} else {
  const execute = args.includes('--execute');
  const vendorIndex = args.indexOf('--vendor');
  const vendor = vendorIndex < 0 ? 'unspecified' : args[vendorIndex + 1];
  if (vendorIndex >= 0 && !['claude', 'codex', 'muse'].includes(vendor)) throw new Error('Smoke vendor must be claude, codex or muse');
  const forwarded = args.filter((arg, index) => arg !== '--execute'
    && (vendorIndex < 0 || index !== vendorIndex && index !== vendorIndex + 1));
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
  process.stderr.write(JSON.stringify({ vendor, stage: 'resolve', exitCode: resolved.code, executed: false }) + '\n');
  if (resolved.code === 0 && execute) {
    const plan = JSON.parse(resolved.output);
    const invocation = plan.invocation;
    if (invocation?.readiness !== 'launchable' || !invocation.accessRole || !invocation.shellCommand) {
      throw new Error('Signed role has no launchable shell handoff');
    }
    const { readRoleHookSettings } = await importImpl(import.meta.url, 'roles/launch.js');
    const context = await readRoleHookSettings(invocation);
    if ((context.provider ?? 'claude') !== vendor) throw new Error('Smoke --vendor differs from bound hook provider');
    if ((vendor !== 'codex' && context.accessRole.name !== 'research') || context.permissions.auditLevel === 'minimal') throw new Error('Smoke requires standard/verbose audit, and a research profile for Claude/Muse');
    const { resolveStorage } = await importImpl(import.meta.url, 'storage/index.js');
    const storage = await resolveStorage('activity_log', invocation.cwd);
    const before = await storage.read('activity.log') ?? '';
    const launched = await run('/bin/bash', ['-c', invocation.shellCommand],
      Math.min((invocation.health?.hardTimeoutSeconds ?? 1800) * 1000, 1_800_000));
    const evidence = roleSmokeEvidence(before, await storage.read('activity.log') ?? '', invocation, vendor);
    process.exitCode = launched.code || (evidence.passed ? 0 : 1);
    process.stderr.write(JSON.stringify({ vendor, stage: 'execute', exitCode: launched.code, executed: true,
      role: invocation.accessRole.name, ...evidence, claimsVerified: false }) + '\n');
  }
}
