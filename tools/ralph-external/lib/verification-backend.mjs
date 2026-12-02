/** Shared verifier backend vocabulary. A backend exposes id, mode, probe(options),
 * and wrap(argv, {worktree, outputDir, scratch, cwd, env, envNames, capabilities}).
 * probe returns capability statuses plus evidence; wrap returns an absolute launch argv.
 * Only the conductor supplies backend implementations and probe dependencies.
 */
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const VERIFICATION_CAPABILITIES = Object.freeze([
  'writeConfinement', 'homeReadIsolation', 'tmpIsolation', 'networkIsolation',
  'tmpWriteConfinement', 'noNewPrivileges', 'arbitraryPathReadIsolation',
]);
export const REQUIRED_VERIFICATION_CAPABILITIES = Object.freeze([
  'writeConfinement', 'homeReadIsolation', 'networkIsolation', 'tmpIsolation',
  'tmpWriteConfinement', 'noNewPrivileges',
]);
export const VERIFICATION_MODES = Object.freeze(['systemd-unit', 'bwrap']);
export function missingRequiredCapabilities(capabilities) {
  if (!VERIFICATION_MODES.includes(capabilities?.mode)) return [...REQUIRED_VERIFICATION_CAPABILITIES];
  return REQUIRED_VERIFICATION_CAPABILITIES.filter(name => capabilities[name] !== 'enforced');
}
export function unavailableBackend(backend, reason) {
  return { backend, mode: 'degraded', reason,
    ...Object.fromEntries(VERIFICATION_CAPABILITIES.map(name => [name, 'degraded'])),
    evidence: [{ backend, reason }], degraded: [{ capability: 'probe', reason }] };
}

/** Grants cannot reveal a whole private home/tmp tree or widen the read-only root. */
export function verificationWriteGrants({ worktree, outputDir, scratch = [], home = homedir() }) {
  if (!worktree) throw new Error('verifier requires a worktree');
  const grants = [...new Set([worktree, outputDir, ...scratch].filter(value => value !== undefined))];
  for (const grant of grants) {
    if (typeof grant !== 'string' || !path.isAbsolute(grant) || grant.includes('\0')
      || realpathSync(grant) !== grant || !statSync(grant).isDirectory()
      || ['/', home, '/tmp', '/var/tmp', '/proc', '/dev'].some(root => root === grant || root.startsWith(`${grant}/`))) {
      throw new Error('verifier grants must be canonical directories narrower than root/home/tmp');
    }
  }
  return grants;
}

/** Until real-host qualification exists, discovery of a platform tool proves no capability. */
export function unsupportedVerificationBackend(platform) {
  const reason = platform === 'darwin'
    ? 'macOS verifier isolation unavailable: Seatbelt/sandbox-exec has no qualified home-read and private-tmp profile; real macOS qualification required'
    : platform === 'win32'
      ? 'Windows verifier isolation unavailable: AppContainer/restricted-token jobs and WSL2 have no qualified verifier backend; real Windows qualification required (WSL must run the Linux verifier and probe there)'
      : `verifier isolation unavailable on unsupported platform ${platform}`;
  return { id: platform === 'darwin' ? 'seatbelt' : platform === 'win32' ? 'windows' : platform,
    probe() { return unavailableBackend(this.id, reason); },
    wrap() { throw new Error(reason); } };
}
