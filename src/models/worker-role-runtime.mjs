// Role enforcement is part of the existing installation scope, never a grant.
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { qualificationDigest } from './qualification-digest.mjs';

export const roleBoundaryIdentity = 'aiwg:role-hooks-bwrap-proxy-v4';
export const roleBoundaryControls = ['tools', 'paths', 'roleGates', 'audit', 'sandbox'];
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export function workerRolePackageRoot(moduleUrl) {
  return new URL(moduleUrl.includes('/dist/src/') ? '../../../' : '../../', moduleUrl);
}
export function workerRoleRuntimeBinding() {
  // Source and packaged layouts use the same tools. resolveImpl pins compiled
  // action/HITL dependencies separately in the installation runtime closure.
  const root = workerRolePackageRoot(import.meta.url);
  const files = ['tools/ralph-external/lib/worker-role-hook.mjs',
    'tools/cli/worker-role-probe.mjs', 'tools/cli/worker-role-probe-hook.mjs',
    'tools/ralph-external/lib/worker-role-boundary.mjs',
    'tools/ralph-external/lib/worker-role-boundary-check.mjs',
    'tools/ralph-external/lib/worker-role-grants.mjs',
    'tools/ralph-external/lib/worker-role-exec.mjs',
    'tools/ralph-external/lib/worker-role-channel.mjs',
    'tools/ralph-external/lib/worker-role-network-policy.mjs',
    'tools/ralph-external/lib/worker-role-proxy.mjs',
    'tools/ralph-external/lib/worker-role-network-launch.mjs',
    'tools/ralph-external/lib/worker-role-lifecycle.mjs',
    'tools/ralph-external/lib/worker-role-signals.mjs',
    'tools/ralph-external/lib/verification-bwrap.mjs',
    'tools/ralph-external/lib/verification-backend.mjs',
    'tools/ralph-external/lib/verification-isolation.mjs',
    'tools/ralph-external/lib/worker-role-codex-home.mjs',
    'tools/ralph-external/lib/worker-shell-capture.mjs',
    'tools/ralph-external/lib/worker-isolation.mjs',
    'tools/ralph-external/lib/worker-isolation-args.mjs',
    'tools/ralph-external/session-launcher.mjs'];
  const entries = files.map(name => ({ name, digest: digest(readFileSync(new URL(name, root))) }));
  const vendor = 'src/models/worker-role-vendors.mjs';
  entries.push({ name: vendor, digest: digest(readFileSync(new URL(existsSync(new URL(vendor, root)) ? vendor : `dist/${vendor}`, root))) });
  for (const name of ['dist/src/roles/launch.js', 'dist/src/roles/worker.js', 'dist/src/roles/tool-hook.js', 'dist/src/roles/audit.js', 'dist/src/roles/scope-records.js', 'dist/src/storage/written-files.js', 'dist/src/policy/hitl-check.js', 'dist/src/models/worker-invocation-policy.js']) {
    entries.push({ name, digest: digest(readFileSync(new URL(name, root))) });
  }
  return { script: fileURLToPath(new URL(files[0], root)), scriptDigest: entries[0].digest,
    digest: qualificationDigest(entries), files: entries };
}
export function workerRoleBoundary() {
  return { kind: 'os', identity: roleBoundaryIdentity, digest: workerRoleRuntimeBinding().digest,
    controls: [...roleBoundaryControls] };
}
