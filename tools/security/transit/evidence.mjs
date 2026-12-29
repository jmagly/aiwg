// Keep review evidence outside authority trees and publish complete files atomically.
import { join, sep } from 'node:path';
import { importImpl } from '../../_resolve-impl.mjs';
import { refuse } from './input.mjs';
const impl = name => importImpl(import.meta.url, name);
export async function transitEvidence(directory) {
  const { runtime } = await impl('effects/host-registry/runtime.mjs');
  const { accountPaths, checkedAncestors, checkedFile, atomicPublish, digest } = await impl('effects/host-registry/files.mjs');
  const { canonicalBytes } = await impl('effects/host-registry/json.mjs');
  const { account, security } = accountPaths();
  const reserved = () => {
    const resolved = runtime.fs.realpathSync(directory);
    const roots = [security, join(account.homedir, '.config/aiwg')].map(path => runtime.fs.realpathSync(path));
    if ([directory, resolved].some(path => path.split(sep).includes('.aiwg'))
      || roots.some(root => [directory, resolved].some(path => path === root || path.startsWith(root + sep)))) refuse('TRANSIT_EVIDENCE_DIRECTORY_RESERVED');
  };
  reserved();
  const recheckAncestors = checkedAncestors(directory, account.uid, directory);
  const recheck = () => { reserved(); recheckAncestors(); };
  if ((runtime.fs.lstatSync(directory).mode & 0o7777) !== 0o700) refuse('TRANSIT_EVIDENCE_DIRECTORY_UNSAFE');
  const save = value => {
    recheck();
    const bytes = canonicalBytes(value), hash = digest(bytes), path = join(directory, `${hash.slice(7)}.json`);
    try {
      if (!checkedFile(path, account.uid, 64 * 1024).equals(bytes)) refuse('TRANSIT_EVIDENCE_CHANGED');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      atomicPublish(path, bytes, account.uid);
    }
    if (!checkedFile(path, account.uid, 64 * 1024).equals(bytes)) refuse('TRANSIT_EVIDENCE_CHANGED');
    recheck(); return { path, digest: hash };
  };
  return { save, recheck };
}
