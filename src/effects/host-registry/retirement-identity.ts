// Retirement removes authority when the recorded path no longer resolves to the enrolled identity.
import { runtime } from './runtime.mjs';
import { directoryIdentity, sameFilesystemIdentity } from './identity.mjs';
import type { HostDirectory } from './schema-types.js';
export function identityIsReachable(identity: HostDirectory): boolean {
  try {
    const stat = runtime.fs.statSync(identity.path);
    if (!stat.isDirectory()) return false;
    return sameFilesystemIdentity(directoryIdentity(identity.path), identity);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}
