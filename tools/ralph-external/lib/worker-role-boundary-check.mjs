// The marker alone is never evidence. It is bound to the immutable launch
// settings, and the hook must observe private namespaces and a read-only root.
import { readFile, readlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export const roleBoundaryMarker = context => digest(JSON.stringify([context.finalPath, context.runtimeDigest, context.hostNamespaces]));
export async function verifyRunningRoleBoundary(context, { environment = process.env, read = readFile, link = readlink } = {}) {
  if (!context.hostNamespaces || environment.AIWG_ROLE_BOUNDARY !== roleBoundaryMarker(context)) throw new Error('verified systemd role boundary required');
  for (const name of ['mnt', 'user', ...(context.permissions.network === 'deny' ? ['net'] : [])]) {
    const actual = await link(`/proc/self/ns/${name}`);
    if (!new RegExp(`^${name}:\\[\\d+\\]$`).test(actual) || !context.hostNamespaces[name] || actual === context.hostNamespaces[name]) throw new Error('role boundary namespace verification failed');
  }
  const status = await read('/proc/self/status', 'utf8');
  const mounts = await read('/proc/self/mountinfo', 'utf8');
  if (!/^NoNewPrivs:\s+1$/m.test(status) || !mounts.split('\n').some(line => {
    const fields = line.split(' '); return fields[4] === '/' && fields[5]?.split(',').includes('ro');
  })) throw new Error('role boundary read-only root or NoNewPrivileges missing');
  return true;
}
