// Resolve repository access paths and validate linked worktrees using files only.
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Resolve existing ancestors too, so new files cannot escape through symlinks. */
export function accessRealPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    // A dangling symlink is not a new path.
    try { lstatSync(path); return null; } catch { /* Missing component. */ }
    const parent = dirname(path);
    if (parent === path) return null;
    const realParent = accessRealPath(parent);
    return realParent === null ? null : join(realParent, basename(path));
  }
}

export function isSameOrInside(candidate: string, root: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export interface LinkedAccessWorktree {
  root: string;
  commonDir: string;
  mainRoot: string;
}

export function linkedAccessWorktree(path: string): LinkedAccessWorktree | null {
  let current = accessRealPath(resolve(path));
  while (current) {
    const marker = join(current, '.git');
    try {
      const markerStat = lstatSync(marker);
      if (!markerStat.isFile()) return null;
      const text = readFileSync(marker, 'utf8').trim();
      const match = /^gitdir: ([^\r\n]+)$/.exec(text);
      if (!match) return null;
      const admin = realpathSync(resolve(current, match[1]));
      const commonText = readFileSync(join(admin, 'commondir'), 'utf8').trim();
      const backText = readFileSync(join(admin, 'gitdir'), 'utf8').trim();
      if (!commonText || !backText || /[\r\n]/.test(commonText + backText)) return null;
      const commonDir = realpathSync(resolve(admin, commonText));
      const expectedAdmin = realpathSync(join(commonDir, 'worktrees', basename(admin)));
      if (admin !== expectedAdmin || realpathSync(dirname(admin)) !== realpathSync(join(commonDir, 'worktrees'))
        || realpathSync(resolve(admin, backText)) !== realpathSync(marker)
        || basename(commonDir) !== '.git' || !statSync(commonDir).isDirectory()) return null;
      return { root: current, commonDir, mainRoot: dirname(commonDir) };
    } catch {
      // Only a missing marker permits walking upward; malformed links fail closed.
      try { lstatSync(marker); return null; } catch (markerError) {
        if (!['ENOENT', 'ENOTDIR'].includes((markerError as NodeJS.ErrnoException).code ?? '')) return null;
      }
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}
