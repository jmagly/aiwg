// Explain file-provider failures using metadata only, never underlying error text or key bytes.
import { lstat } from 'node:fs/promises';
import { shellCommand } from './host-registry/arguments.js';

export async function fileKeyCause(path: string, subsystem: string): Promise<{ cause: string; shortCause: string }> {
  const restore = 'Restore the original key as a regular file here, or correct effects.keyProvider.path in aiwg.config.';
  try {
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) return { shortCause: 'symbolic link', cause: `The key path is a symbolic link. ${restore}` };
    if (!stat.isFile()) return { shortCause: 'not a regular file', cause: `The key path is not a regular file. ${restore}` };
    if (stat.mode & 0o077) return { shortCause: 'wrong permissions',
      cause: `Only you may be able to read it. Fix it with: ${shellCommand(['chmod', '600', path])}` };
    if (!stat.size) return { shortCause: 'empty file', cause: `The key file is empty. Restore the original key, or for a new ledger run: aiwg effect keys init --subsystem ${subsystem}` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { shortCause: 'missing file',
      cause: `The key file is missing. Restore the original key, or for a new ledger run: aiwg effect keys init --subsystem ${subsystem}` };
  }
  return { shortCause: 'access denied', cause: 'Check that you own the file and can open its parent directories, then try again.' };
}
