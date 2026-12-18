// Explain unsafe ancestor metadata without exposing account locators to worker channels.
import { runtime } from './runtime.mjs';
import { refuse, sandboxMappingMessage } from './errors.mjs';
import { publicWorkerChannel } from './worker-channel.mjs';

function sandboxOwner(uid) {
  if (uid === 65534) return true;
  if (runtime.platform() !== 'linux') return false;
  try {
    const value = runtime.fs.readFileSync('/proc/sys/kernel/overflowuid', 'utf8').trim();
    return /^\d+$/.test(value) && Number(value) === uid;
  } catch { return false; }
}

export function refuseUnsafeAncestor(path, st, uid, ownerOnly = false) {
  const folder = publicWorkerChannel() ? 'Folder' : `Folder ${JSON.stringify(path)}`;
  let rule;
  if (!st.isDirectory()) rule = 'not a directory';
  else if (ownerOnly || ![0, uid].includes(st.uid)) {
    rule = `owned by uid ${st.uid}; expected you (uid ${uid})${ownerOnly ? ' here (root is only allowed before your directory or with the sticky bit)' : ' or root'}`;
  } else {
    rule = st.mode & 0o1000
      ? 'group- or other-writable; the sticky bit is only accepted for a root-owned source ancestor'
      : 'group- or other-writable without the sticky bit';
  }
  const hint = sandboxOwner(st.uid) ? `${sandboxMappingMessage}\n` : '';
  refuse('REGISTRY_ANCESTOR_UNSAFE', `${hint}${folder}: ${rule}`);
}
