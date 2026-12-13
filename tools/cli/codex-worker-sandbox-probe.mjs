// Model-free Codex sandbox and flake-only Nix readiness checks.
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { importImpl } from '../_resolve-impl.mjs';
const { codexSandboxArgs } = await importImpl(import.meta.url, 'config/codex-worker-sandbox.mjs');
const { redactModelDiscoveryText } = await importImpl(import.meta.url, 'models/model-discovery.js');
const { redactCredentialText } = await importImpl(import.meta.url, 'mcp/credentials.mjs');

export async function checkCodexWorkerSandbox({ executable, environment, cwd, sandbox = 'workspace-write', codexSandbox, timeoutMs = 10_000 }) {
  if (sandbox === 'external') return { status: 'skipped', reason: 'CLI sandbox is disabled by explicit external policy' };
  const args = ['sandbox', ...codexSandboxArgs(codexSandbox, sandbox, true), '--', '/bin/sh', '-c'];
  const options = { cwd, env: environment, timeout: timeoutMs, maxBuffer: 64 * 1024, killSignal: 'SIGKILL' };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try { await promisify(execFile)(executable, [...args, 'true'], options); break; }
    catch (error) {
      // execFile marks a timer kill with null exit code; output overflow and
      // spawn errors have their own codes and must never trigger a retry.
      const timedOut = error.killed === true && error.signal === 'SIGKILL' && error.code === null;
      if (timedOut && attempt === 1) continue;
      let stderr = String(error.stderr ?? '');
      for (const [name, value] of Object.entries(environment ?? {})) {
        if (value && /token|secret|password|key|auth|cookie/i.test(name)) stderr = stderr.replaceAll(value, '[REDACTED]');
      }
      stderr = redactModelDiscoveryText(redactCredentialText(stderr));
      const outcome = timedOut ? `timed out after ${timeoutMs} ms per attempt (2 attempts)` : 'failed';
      throw new Error(`Codex sandbox no-op check ${outcome}; exit code=${JSON.stringify(error.code ?? null)}, signal=${JSON.stringify(error.signal ?? null)}, killed=${error.killed === true}; stderr=${JSON.stringify(stderr || '(empty)')}. Verify PATH and host sandbox support before qualifying again`);
    }
  }
  try { await access(path.join(cwd, 'flake.nix')); }
  catch { return { status: 'passed' }; }
  // Check the daemon separately: offline metadata can fail for missing inputs
  // even on a host where the socket is usable. Never run project tests/builds.
  const nix = 'nix --extra-experimental-features "nix-command flakes"';
  const probe = async command => {
    try { await promisify(execFile)(executable, [...args, command], options); return 'available-in-sandbox'; }
    catch { return 'unavailable-in-sandbox'; }
  };
  const daemon = await probe(`${nix} store info --store daemon --offline >/dev/null`);
  const metadata = await probe(`${nix} flake metadata --offline --no-write-lock-file --json . >/dev/null`);
  const guide = '$AIWG_ROOT/docs/getting-started/worker-nix.md';
  // Availability describes the direct-execution route, conditional on conductor
  // preparation; the no-op above does not validate a project's built entry.
  const findings = [
    `nix: daemon route ${daemon}`,
    `nix: prebuilt-entry route available after conductor resolve/build/cache warm-up; see ${guide}`,
  ];
  if (metadata === 'unavailable-in-sandbox') findings.push('nix: offline flake metadata unavailable in the worker sandbox');
  if (codexSandbox?.nixDaemonSocket && daemon === 'unavailable-in-sandbox') {
    findings.push(`nixDaemonSocket: ineffective on this platform; in-sandbox daemon socket probe failed; leave off on Linux; see ${guide}`);
  }
  // Raw subprocess output can contain environment values. Findings remain
  // informational and do not block an otherwise valid installation approval.
  return { status: 'passed', nix: daemon, nixMetadata: metadata,
    nixRoutes: { daemon, prebuiltEntry: 'available-after-conductor-prebuild' }, findings,
    message: `Conductor must resolve and build the declared test app, warm its caches, and pass the exact program to the worker. Project test results remain unverified. See ${guide}` };
}
