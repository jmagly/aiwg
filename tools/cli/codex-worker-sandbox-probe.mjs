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
  // No project test is run by doctor. Offline metadata checks fetcher-cache
  // access and store info checks the daemon; never update the lockfile.
  const nix = 'nix --extra-experimental-features "nix-command flakes"';
  const command = `${nix} store info --store daemon --offline >/dev/null && ${nix} flake metadata --offline --no-write-lock-file --json . >/dev/null`;
  try {
    await promisify(execFile)(executable, [...args, command], options);
    return { status: 'passed', nix: 'available-in-sandbox' };
  } catch {
    // Raw output can contain environment values. Keep the finding stable and
    // advisory: the conductor can run the project's declared test entry point.
    return { status: 'passed', nix: 'unavailable-in-sandbox',
      finding: 'nix: unavailable-in-sandbox',
      message: 'Run the declared Nix test entry point on the conductor; sandbox readiness does not establish project test results.' };
  }
}
