// Prepare worker stdin and internal attribution for shell and spawned MCP transports.
import { requiresWorkerReceipt } from '../../models/worker-receipts.mjs';
import { directWorkerEnvironment } from '../../config/worker-attribution.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, readdir, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function markWorkerServer(server, invocation, invocationId) {
  if (!invocation?.cwd || !invocation?.selected?.group) return server;
  return { ...server, env: { ...server.env,
    ...directWorkerEnvironment({ ...invocation, ...(invocationId ? { invocationId } : {}) }) } };
}

/** Sweep old private directories only for dead conductors; PID reuse retains
 * them. Runtime files keep prompts out of git, but cannot isolate same-user workers. */
export async function sweepWorkerStdin(root = tmpdir(), { staleMs = 86400000, now = Date.now(),
  isAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } } } = {}) {
  try {
    for (const name of await readdir(root)) {
      const match = /^aiwg-worker-stdin-(\d+)-[A-Za-z0-9]+$/.exec(name);
      if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) <= 0 || isAlive(Number(match[1]))) continue;
      const directory = path.join(root, name);
      try {
        const stat = await lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink() || now - stat.mtimeMs < staleMs
          || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700))) continue;
        await rm(directory, { recursive: true, force: true });
      } catch { /* best-effort stale cleanup must not prevent registration */ }
    }
  } catch { /* missing/inaccessible runtime root */ }
}

export async function prepareWorkerStdin(bytes, root = tmpdir()) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(path.join(root, `aiwg-worker-stdin-${process.pid}-`));
  const stdinPath = path.join(directory, 'stdin');
  let cleanupTask;
  const cleanup = () => cleanupTask ??= rm(directory, { recursive: true, force: true }).catch(() => {
    console.error('[worker-invoke] private stdin cleanup failed; retained for stale sweep');
  });
  try {
    await writeFile(stdinPath, bytes, { flag: 'wx', mode: 0o600 });
    return { stdinPath, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function launchPreparedShellWorker(invocation, { allowDegraded, config, name, live, readers, thresholdOverlay,
  memoryMaxGb, driver, servedRoot, isolation, spawn, spawnAsync, stdinRuntimeRoot, admission, invocationId, dispatchGuard },
  { loadRalphExternal, readBoundedFile, importImpl, describeGateFailures }) {
  let attempt;
  let cleanup = () => Promise.resolve();
  try {
    if (requiresWorkerReceipt(invocation.selected)) throw new Error('Unrecorded shell launch cannot provide required worker receipts');
    const { planDirectWorkerLaunch } = await loadRalphExternal('session-launcher.mjs');
    if (!Number.isFinite(memoryMaxGb) || memoryMaxGb <= 0) throw new Error('Worker isolation requires a positive memoryMaxGb ceiling');
    const brief = await readBoundedFile(invocation.briefPath, 262144, servedRoot);
    if (`sha256:${createHash('sha256').update(brief).digest('hex')}` !== invocation.briefDigest) {
      throw new Error('Worker prompt digest changed');
    }
    const { workerStdinBytes } = await importImpl('serve/worker-stdin-frame.mjs');
    // Same final-output contract the launcher adds (#4156): stdin profiles get the wrapped brief, and
    // file-based profiles get a derived brief through the launcher's own artifact materializer.
    const { workerPromptBrief } = await loadRalphExternal('lib/worker-prompt.mjs');
    if (invocation.stdin === 'closed' && (invocation.argv ?? []).includes(invocation.briefPath)) {
      const { materializeWorkerArtifacts } = await loadRalphExternal('lib/worker-artifacts.mjs');
      // The materializer needs its quarantine outside the worker tree but on the same filesystem
      // (atomic rename; /tmp is often a separate tmpfs), so it sits beside the worker tree.
      const artifactRoot = await mkdtemp(path.join(path.dirname(invocation.cwd), '.aiwg-worker-artifacts-'));
      cleanup = () => rm(artifactRoot, { recursive: true, force: true });
      const materialized = await materializeWorkerArtifacts(invocation, artifactRoot,
        { brief, invocationId: invocationId ?? invocation.invocationId ?? randomUUID() });
      invocation = { ...invocation, argv: materialized.argv };
    }
    let stdinPath;
    const bytes = workerStdinBytes(invocation, workerPromptBrief(brief, invocation.finalPath), driver);
    if (bytes !== null) {
      const artifactCleanup = cleanup;
      const prepared = await prepareWorkerStdin(bytes, stdinRuntimeRoot);
      stdinPath = prepared.stdinPath;
      cleanup = () => Promise.all([prepared.cleanup(), artifactCleanup()]);
    }
    const markers = directWorkerEnvironment({ ...invocation, ...(invocationId ? { invocationId } : {}) });
    const launch = await planDirectWorkerLaunch({ invocation, config, allowDegraded, name, live, readers,
      env: { ...Object.fromEntries((invocation.envNames ?? []).filter(name => process.env[name] !== undefined)
        .map(name => [name, process.env[name]])), ...markers },
      envNames: [...new Set([...(invocation.envNames ?? []), ...Object.keys(markers)])],
      thresholdOverlay, memoryMaxGb, stdinPath, ownedGroup: true,
      isolation: invocation.isolation === 'native-sandbox' ? { mode: 'native-sandbox' } : isolation,
      ...(invocation.isolation === 'native-sandbox' ? { attached: true, stdin: bytes === null ? 'closed' : 'open' } : {}),
      admission, invocationId, dispatchGuard,
      spawn, spawnAsync, onSpawnAttempt: value => {
        attempt = value;
        value.child?.once('close', (exitCode, signalCode) => { Object.assign(value, { closed: true, exitCode, signalCode }); });
      },
    });
    if (launch.mode === 'native-sandbox' && launch.child) {
      // The native CLI owns its sandbox; the existing owned-group wrapper
      // supplies stdin and stop authority outside the conductor unit.
      launch.child.stdout?.resume();
      launch.child.stderr?.resume();
      launch.child.stdin?.on('error', () => {});
      launch.child.stdin?.end(bytes ?? undefined);
    }
    const launchAttempted = !!(attempt?.unit || attempt?.pid);
    if (!launch.launched && !launchAttempted) await cleanup();
    return { ...launch, launchAttempted, spawnObservation: attempt, ownedGroup: ['degraded', 'native-sandbox'].includes(launch.mode) && !!launch.pid, cleanup,
      diagnostic: launch.diagnostic ?? describeGateFailures(launch.failures) };
  } catch (error) {
    if (attempt?.unit || attempt?.pid) {
      return { ...attempt, spawnObservation: attempt, ownedGroup: ['degraded', 'native-sandbox'].includes(attempt.mode), launched: false, launchAttempted: true, cleanup, diagnostic: error.message };
    }
    error.workerNotLaunched = true;
    await cleanup();
    throw error;
  }
}
