// A marker is only a binding: actual namespace, mount and authority checks are mandatory.
import { readFile, readlink, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ROLE_MARKER_TARGET } from './verification-bwrap.mjs';
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export const roleBoundaryMarker = context => digest(JSON.stringify([context.finalPath, context.runtimeDigest,
  context.hostNamespaces, context.verifiedBundleDigest, context.hiddenAuthorityPaths]));
export async function verifyRunningRoleBoundary(context, { environment = process.env, read = readFile, link = readlink, stat = lstat } = {}) {
  // Muse runs hooks without the launch environment; the marker path is always present.
  const marker = environment.AIWG_ROLE_BOUNDARY ?? await link(ROLE_MARKER_TARGET).catch(() => undefined);
  if (!context.hostNamespaces || marker !== roleBoundaryMarker(context)) throw new Error('verified bwrap role boundary required');
  for (const name of ['mnt', 'user', 'pid', 'ipc', 'uts', 'net']) {
    const actual = await link(`/proc/self/ns/${name}`);
    if (!new RegExp(`^${name}:\\[\\d+\\]$`).test(actual) || !context.hostNamespaces[name] || actual === context.hostNamespaces[name]) throw new Error('role boundary namespace verification failed');
  }
  const status = await read('/proc/self/status', 'utf8');
  const mounts = await read('/proc/self/mountinfo', 'utf8');
  if (!/^NoNewPrivs:\s+1$/m.test(status) || !/^CapEff:\s+0+$/m.test(status) || !mounts.split('\n').some(line => {
    const fields = line.split(' '); return fields[4] === '/' && fields[5]?.split(',').includes('ro');
  })) throw new Error('role boundary read-only root, dropped capabilities or NoNewPrivileges missing');
  const uid = process.getuid();
  const forbidden = [`/run/user/${uid}/aiwg-ledger/key`, `/run/user/${uid}/bus`, `/run/user/${uid}/systemd/private`,
    '/run/dbus/system_bus_socket', '/run/docker.sock', '/var/run/docker.sock',
    ...(context.hiddenAuthorityPaths ?? []).map(path => `${path}/key`)];
  for (const path of forbidden) {
    try { await stat(path); }
    catch (error) { if (['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) continue; throw error; }
    throw new Error('role boundary host authority is reachable');
  }
  return true;
}
