// Role enforcement is part of the existing installation scope, never a grant.
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { qualificationDigest } from './qualification-digest.mjs';

export const roleBoundaryIdentity = 'aiwg:role-hooks-systemd-v1';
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
    'tools/ralph-external/lib/worker-role-codex-home.mjs',
    'tools/ralph-external/lib/worker-shell-capture.mjs',
    'tools/ralph-external/lib/worker-isolation.mjs',
    'tools/ralph-external/lib/worker-isolation-args.mjs',
    'tools/ralph-external/session-launcher.mjs'];
  const entries = files.map(name => ({ name, digest: digest(readFileSync(new URL(name, root))) }));
  const vendor = 'src/models/worker-role-vendors.mjs';
  entries.push({ name: vendor, digest: digest(readFileSync(new URL(existsSync(new URL(vendor, root)) ? vendor : `dist/${vendor}`, root))) });
  return { script: fileURLToPath(new URL(files[0], root)), scriptDigest: entries[0].digest,
    digest: qualificationDigest(entries), files: entries };
}
export function workerRoleBoundary() {
  return { kind: 'os', identity: roleBoundaryIdentity, digest: workerRoleRuntimeBinding().digest,
    controls: [...roleBoundaryControls] };
}
