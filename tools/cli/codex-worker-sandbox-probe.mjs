// Model-free Codex sandbox and flake-only Nix readiness checks.
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { importImpl } from '../_resolve-impl.mjs';
const { codexSandboxArgs } = await importImpl(import.meta.url, 'config/codex-worker-sandbox.mjs');

export async function checkCodexWorkerSandbox({ executable, environment, cwd, sandbox = 'workspace-write', codexSandbox }) {
  if (sandbox === 'external') return { status: 'skipped', reason: 'CLI sandbox is disabled by explicit external policy' };
  const args = ['sandbox', ...codexSandboxArgs(codexSandbox, sandbox, true), '--', '/bin/sh', '-c'];
  const options = { cwd, env: environment, timeout: 10_000, maxBuffer: 64 * 1024, killSignal: 'SIGKILL' };
  try { await promisify(execFile)(executable, [...args, 'true'], options); }
  catch { throw new Error('Codex sandbox no-op check failed; verify PATH and host sandbox support before qualifying again'); }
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
