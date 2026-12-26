// Remove only byte-identical run-owned bootstrap files when adoption is refused before commit.
import { lstatSync, readdirSync, readFileSync, rmSync, rmdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { impl } from './qualification-api.mjs';
import { hash } from './qualification-evidence.mjs';
function snapshot(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error('PIV_WORKSPACE_RECOVERY_REQUIRED');
  return { inode: String(stat.ino), birth: stat.birthtimeMs, mode: stat.mode,
    contents: stat.isDirectory() ? readdirSync(path).sort().map(name => [name, snapshot(join(path, name))]) : hash(readFileSync(path)) };
}
export function refusedAdoptionCleanup(ctx, ownership, paths) {
  if (ownership) return () => {};
  const resources = paths.map(path => ({ path, before: JSON.stringify(snapshot(path)) }));
  return async () => {
    const { accountPaths } = await impl('effects/host-registry/files.mjs');
    const { withRegistryLock, readUnlocked, pendingJournal } = await impl('effects/host-registry/store.mjs');
    const account = accountPaths();
    await withRegistryLock(account, () => {
      if (pendingJournal(account)) return;
      const routine = ctx.ownership.routine, view = readUnlocked(account);
      if (view?.registry.providers.some(p => p.id === routine.id || p.publicSpkiDer === routine.publicKey
        || p.kind === 'file' && p.path === routine.path)) return;
      // Preserve the protected recovery record if any run-owned resource changed during review.
      if (!resources.every(({ path, before }) => existsSync(path) && JSON.stringify(snapshot(path)) === before)) return;
      for (const { path } of resources) rmSync(path, { recursive: true });
      const routineDirectory = dirname(paths[2]);
      if (readdirSync(routineDirectory).length === 0) rmdirSync(routineDirectory);
      ctx.report.vectors = ctx.report.vectors.filter(v => v.name !== 'bootstrap-ownership');
    });
  };
}
