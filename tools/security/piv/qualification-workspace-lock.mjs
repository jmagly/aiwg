// Serialize bootstrap and adoption with the directory-lock protocol used by host-registry workspace operations.
import { join } from 'node:path';
import { impl, requireCase } from './qualification-api.mjs';
export async function workspaceLease(identity) {
  const { acquireDirectoryLock, DirectoryLockContentionError } = await impl('artifacts/prebuilt-build-lock.js');
  const { accountPaths } = await impl('effects/host-registry/files.mjs');
  const { objectDigest } = await impl('effects/host-registry/operation.js');
  const paths = accountPaths(), { path: _path, ...physical } = identity;
  try {
    const release = await acquireDirectoryLock(join(paths.account.homedir, `.piv-workspace-${objectDigest(physical).slice(7)}.lock`),
      { timeoutMs: 0, reclaimDeadOwner: true });
    return { release };
  } catch (error) {
    requireCase(!(error instanceof DirectoryLockContentionError), 'PIV_WORKSPACE_BUSY');
    throw error;
  }
}
