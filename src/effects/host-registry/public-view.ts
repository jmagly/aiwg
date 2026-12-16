// Lock-free double sampling for diagnostic command rendering; this reader never creates a lock or directory.
import { assertAccount, checkedAncestors, checkedFile, digest } from './files.mjs';
import { parseProtectedJson } from './json.mjs';
import { validateRegistry, validateShape } from './schema.mjs';
import { directoryIdentity } from './identity.mjs';
import { PublicHostReadError } from '../../security/trust-host-read.mjs';
import type { HostRegistry } from './schema-types.js';
export function readDiagnosticRegistry(): { registry: HostRegistry; bytes: Buffer; digest: string } | null {
  const paths = assertAccount();
  let recheck: () => void;
  try { recheck = checkedAncestors(paths.security, paths.account.uid, paths.security); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  directoryIdentity(paths.account.homedir, paths.context);
  const pending = () => {
    for (const file of [paths.journal, paths.lock]) {
      try {
        const bytes = checkedFile(file, paths.account.uid);
        if (file === paths.journal) validateShape('journal', parseProtectedJson(bytes));
        throw new PublicHostReadError('HOST_TRANSACTION_PENDING', 5);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
  };
  pending();
  let bytes: Buffer;
  try { bytes = checkedFile(paths.registry, paths.account.uid); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { pending(); recheck(); return null; } throw error; }
  const registry = validateRegistry(parseProtectedJson(bytes)), expected = digest(bytes);
  pending(); recheck();
  if (digest(checkedFile(paths.registry, paths.account.uid)) !== expected) throw new PublicHostReadError('HOST_REGISTRY_CHANGED', 5);
  return { registry, bytes, digest: expected };
}
