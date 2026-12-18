// Fixed-location locked registry reads. Readers never initialize, repair or load credentials.
import { qualifyAccountStorage } from './environment.mjs';
import { dirname, join, parse } from 'node:path';
import { runtime } from './runtime.mjs';
import { refuse } from './errors.mjs';
import { refuseUnsafeAncestor } from './ancestor-refusal.mjs';
import { assertAccount, accountPaths, checkedAncestors, checkedFile, missing, digest } from './files.mjs';
import { parseProtectedJson } from './json.mjs';
import { validateRegistry, validateShape } from './schema.mjs';

import { withRegistryLock } from './lock.mjs';
export { withRegistryLock } from './lock.mjs';
export function readUnlocked(paths) {
  let bytes;
  try { bytes = checkedFile(paths.registry, paths.account.uid); }
  catch (e) { if (missing(e)) return null; throw e; }
  return { registry: validateRegistry(parseProtectedJson(bytes)), digest: digest(bytes), bytes };
}
export function pendingJournal(paths) {
  let bytes;
  try { bytes = checkedFile(paths.journal, paths.account.uid); }
  catch (e) { if (missing(e)) return null; throw e; }
  return validateShape('journal', parseProtectedJson(bytes));
}
export async function readRegistry(context) {
  const paths = assertAccount(context);
  try { checkedAncestors(paths.security, paths.account.uid, paths.security); }
  catch (e) { if (missing(e)) refuse('REGISTRY_MISSING'); throw e; }
  qualifyAccountStorage(paths.context);
  return withRegistryLock(paths, () => {
    if (pendingJournal(paths)) refuse('HOST_TRANSACTION_PENDING');
    const result = readUnlocked(paths);
    if (!result) refuse('REGISTRY_MISSING');
    return result;
  });
}
// Existence diagnosis alone may traverse an OS-root-owned home symlink for Jev absence.
function positivelyAbsent(paths) {
  const fs = runtime.fs;
  let current = parse(paths.registry).root;
  for (const part of paths.registry.slice(current.length).split(/[\\/]/).filter(Boolean)) {
    current = join(current, part);
    let st;
    try { st = fs.lstatSync(current); }
    catch (e) { if (missing(e)) return true; throw e; }
    if (st.isSymbolicLink()) {
      if (st.uid !== 0 || !paths.account.homedir.startsWith(`${current}/`)) refuse('REGISTRY_SYMLINK');
      try { if (!fs.statSync(current).isDirectory()) refuse('REGISTRY_SYMLINK'); } catch { refuse('REGISTRY_SYMLINK'); }
    } else if (current !== paths.registry && (!st.isDirectory() || (runtime.platform() !== 'win32' && (![0, paths.account.uid].includes(st.uid) || (st.mode & 0o022))))) refuseUnsafeAncestor(current, st, paths.account.uid);
  }
  return false;
}
export async function readJevRegistry(context) {
  const paths = accountPaths(context);
  if (positivelyAbsent(paths)) {
    // A first-install journal must not expose a credential during guard activation.
    try { runtime.fs.lstatSync(paths.journal); } catch (e) { if (missing(e)) return null; throw e; }
  }
  assertAccount(context);
  checkedAncestors(dirname(paths.registry), paths.account.uid, paths.security);
  qualifyAccountStorage(paths.context);
  const sample = () => {
    if (runtime.fs.existsSync(paths.lock) || pendingJournal(paths)) refuse('HOST_TRANSACTION_PENDING');
    return readUnlocked(paths);
  };
  const first = sample(), second = sample();
  if (first?.digest !== second?.digest) refuse('HOST_REGISTRY_CHANGED');
  return first;
}
export async function assertRuntimeDowngradeAllowed(context) {
  const view = await readJevRegistry(context);
  if (view?.registry.projects.length) refuse('UNSUPPORTED_SIGNING_RUNTIME_DOWNGRADE');
}
