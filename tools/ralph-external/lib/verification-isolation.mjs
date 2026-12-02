/** Fail-closed verifier backend selection. Worker (writer) isolation is unchanged. */
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { buildSystemdClientEnv } from './systemd-client.mjs';
import { bwrapVerificationBackend, bwrapVerificationEnv } from './verification-bwrap.mjs';
import { systemdVerificationBackend, resetSystemdVerificationCache } from './verification-systemd.mjs';
import { missingRequiredCapabilities, unavailableBackend, unsupportedVerificationBackend } from './verification-backend.mjs';
export { REQUIRED_VERIFICATION_CAPABILITIES, missingRequiredCapabilities } from './verification-backend.mjs';
export { buildVerificationExtraProperties } from './verification-systemd.mjs';

let cached;
const TTL_MS = 5 * 60 * 1000;
export function resetVerificationIsolationCapabilityCache() {
  cached = undefined;
  resetSystemdVerificationCache();
}
export function verificationBackendsForPlatform(platform) {
  return platform === 'linux' ? [bwrapVerificationBackend, systemdVerificationBackend]
    : [unsupportedVerificationBackend(platform)];
}

/** Probes never trust tool presence alone. Rejected alternatives retain exact diagnostics.
 * Spawn/platform injection is conductor-owned test infrastructure, never worker configuration.
 */
export function probeVerificationIsolationCapabilities({ spawn = spawnSync, force = false,
  platform = process.platform } = {}) {
  const key = JSON.stringify([platform, homedir(), process.env.PATH]);
  if (!force && cached?.spawn === spawn && cached.key === key && Date.now() - cached.at < TTL_MS) return cached.result;
  cached = undefined;
  const rejectedBackends = [];
  let last;
  for (const backend of verificationBackendsForPlatform(platform)) {
    let result;
    try { result = backend.probe({ spawn, force: true }); }
    catch (error) { result = unavailableBackend(backend.id, error.message); }
    const missing = missingRequiredCapabilities(result);
    const evidence = result.evidence ?? [{ backend: backend.id, profile: result._profileKey,
      capabilities: Object.fromEntries(['writeConfinement', 'homeReadIsolation', 'tmpIsolation', 'networkIsolation'].map(name => [name, result[name]])),
      degraded: result.degraded }];
    last = { ...result, backend: backend.id, selectedBackend: backend.id, evidence, rejectedBackends: [...rejectedBackends] };
    if (missing.length === 0) {
      cached = { spawn, key, at: Date.now(), result: last };
      return last;
    }
    rejectedBackends.push({ backend: backend.id, reason: result.reason,
      missingCapabilities: missing, degraded: result.degraded, evidence });
  }
  // Retain the last backend's capability detail without claiming it was selected.
  return { ...last, backend: null, selectedBackend: null, rejectedBackends,
    reason: rejectedBackends.map(entry => `${entry.backend}: ${entry.reason}; missing ${entry.missingCapabilities.join(', ')}`).join('; ') };
}

/** There is no degraded launch, including for legacy allowDegradedIsolation callers. */
export function runConfinedCheck({ command, args = [], cwd, worktreeRootReal, outputDirReal,
  envNames = ['PATH', 'HOME'], env = process.env, timeoutMs = 60000,
  spawn = spawnSync, platform = process.platform } = {}) {
  const capabilities = probeVerificationIsolationCapabilities({ spawn, platform });
  const isolation = { mode: capabilities.mode, backend: capabilities.backend,
    reason: capabilities.reason, degraded: capabilities.degraded, evidence: capabilities.evidence,
    rejectedBackends: capabilities.rejectedBackends };
  const unavailable = message => ({ status: null, stdout: '', stderr: '',
    error: { code: 'ISOLATION_UNAVAILABLE', message }, isolation });
  if (!capabilities.backend || missingRequiredCapabilities(capabilities).length > 0) {
    return unavailable(capabilities.reason);
  }
  try {
    const backend = verificationBackendsForPlatform(platform).find(item => item.id === capabilities.backend);
    const checkEnv = { ...env, HOME: homedir() };
    const argv = backend.wrap([command, ...args], { worktree: worktreeRootReal,
      outputDir: outputDirReal, cwd, env: checkEnv, envNames, spawn, capabilities });
    const launchEnv = backend.id === 'systemd' ? buildSystemdClientEnv({ env: checkEnv, envNames })
      : bwrapVerificationEnv(checkEnv, envNames);
    const result = spawn(argv[0], argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, env: launchEnv });
    if (result.error) resetVerificationIsolationCapabilityCache();
    return { ...result, isolation };
  } catch (error) {
    resetVerificationIsolationCapabilityCache();
    return unavailable(`unable to launch ${capabilities.backend} verifier isolation: ${error.message}`);
  }
}
