// Reports the real mount type under a path, so real-volume tests assert what the product does on that host.
import { readFileSync, realpathSync } from 'node:fs';

const unescapeMount = (value) => value.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));

/** Filesystem type of the longest mount containing `path`, read from /proc/self/mountinfo. */
export function realVolumeKind(path) {
  const actual = realpathSync(path);
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map((line) => {
    const [head, tail] = line.split(' - ');
    return { mount: unescapeMount(head.split(' ')[4]), kind: tail?.split(' ')[0] };
  });
  const containing = mounts.filter((m) => actual === m.mount || actual.startsWith(m.mount === '/' ? '/' : `${m.mount}/`));
  containing.sort((a, b) => b.mount.length - a.mount.length);
  if (!containing.length) throw new Error(`no mount contains ${actual}`);
  return containing[0].kind;
}

/** Container overlay roots are refused by design; real ext4, xfs and test-permitted tmpfs must yield identities. */
export const IDENTITY_KINDS = ['ext4', 'xfs', 'tmpfs'];
