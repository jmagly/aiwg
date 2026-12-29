// Verify the coupled workspace/key/run group before refusal cleanup, preserving coherent recovery on any doubt.
import { unlinkSync, rmdirSync, existsSync, writeFileSync, readdirSync, accessSync, constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { impl } from './qualification-api.mjs';
import { creationSnapshot } from './qualification-creation.mjs';
import { finishRefusalCleanup } from './qualification-rollback-final.mjs';
export function refusedAdoptionCleanup(ctx, ownership, manifest) {
  return async () => {
    const kept = [], removed = [];
    const recovery = 'Keep every listed path and this run record. Inspect registry consumers and changed files. Resume with the original workspace and evidence directory while the routine key and reviewed configuration remain intact; otherwise retire enrolled authority through the reviewed public writers before removing any leftovers, then retry with a new empty workspace.';
    const retain = (entry, reason) => kept.push({ path: entry.path, reason });
    try {
      const { accountPaths } = await impl('effects/host-registry/files.mjs');
      const { withRegistryLock, readUnlocked, pendingJournal } = await impl('effects/host-registry/store.mjs');
      const { sameFilesystemIdentity, directoryIdentity, sameDirectoryIdentity } = await impl('effects/host-registry/identity.mjs');
      const account = accountPaths();
      const routinePath = ctx.ownership.routine.path;
      const metadata = new Set([ctx.staging, join(ctx.staging, 'workspace.json'), routinePath]), deferred = [];
      const parents = new Map([...manifest.entries.map(entry => dirname(entry.path)), dirname(manifest.logPath)]
        .map(path => [path, creationSnapshot(path)]));
      const verify = entry => {
        for (let parent = dirname(entry.path); parent !== dirname(parent); parent = dirname(parent)) {
          const expected = manifest.entries.find(row => row.path === parent);
          if (expected && JSON.stringify(creationSnapshot(parent)) !== JSON.stringify(expected.before)) return 'ancestor changed';
        }
        const parent = dirname(entry.path), expected = parents.get(parent);
        if (!expected || expected.kind !== 'directory' || JSON.stringify(creationSnapshot(parent)) !== JSON.stringify(expected)) return 'parent changed or unsafe';
        try { accessSync(parent, constants.W_OK | constants.X_OK); }
        catch { return 'parent not writable and searchable'; }
        if (!entry.before || JSON.stringify(creationSnapshot(entry.path)) !== JSON.stringify(entry.before)) return 'changed, missing or unsafe';
        return null;
      };
      const remove = entry => {
        const reason = verify(entry);
        if (reason) { retain(entry, reason); return; }
        try {
          if (entry.before.kind === 'directory') rmdirSync(entry.path); else unlinkSync(entry.path);
          removed.push(entry.path);
        } catch { retain(entry, 'not empty or removal failed'); }
      };
      const clean = (assertOwned, held) => {
        const routine = ctx.ownership.routine, view = readUnlocked(account);
        const aliases = new Set([routine.id, ...(view?.registry.providers ?? []).filter(p => p.publicSpkiDer === routine.publicKey
          || p.kind === 'file' && p.path === routine.path).map(p => p.id)]);
        const workspace = ctx.options.workspace;
        if (!sameDirectoryIdentity(directoryIdentity(workspace), ctx.ownership.workspace)) throw new Error('Workspace replaced');
        const workspacePath = path => path && (path === workspace || path.startsWith(workspace + '/'));
        const referenced = pendingJournal(account) || view?.registry.providers.some(p => aliases.has(p.id))
          || view?.registry.projects.some(p => p.id === ctx.bootstrapProjectId || workspacePath(p.workspace.path)
            || sameFilesystemIdentity(p.workspace, ctx.ownership.workspace) || workspacePath(p.artifactRoot?.path) || workspacePath(p.gitDir?.path)
            || Object.values(p.routine).some(r => aliases.has(r?.providerRef))
            || [...p.approvals, ...p.retiredApprovals].some(a => aliases.has(a.providerRef)));
        if (referenced) { for (const entry of manifest.entries) retain(entry, 'registry ownership or pending transaction'); return; }
        // Workspace, routine source and recovery metadata form one resource group: preflight every entry.
        for (const entry of manifest.entries) {
          const reason = verify(entry);
          if (reason) retain(entry, reason);
        }
        if (!manifest.logUnchanged()) retain({ path: manifest.logPath }, 'manifest changed');
        else {
          const entry = { path: manifest.logPath, before: creationSnapshot(manifest.logPath) }, reason = verify(entry);
          if (reason) retain(entry, reason);
        }
        if (kept.length) return;
        const ownedLock = path => {
          if (!held || path !== held.path || path !== account.lock) return false;
          assertOwned();
          const live = creationSnapshot(path);
          return live?.kind === 'file' && live.dev === held.dev && live.inode === held.inode;
        };
        const recorded = new Set([...manifest.entries.map(e => e.path), manifest.logPath]);
        const unrecorded = manifest.entries.some(entry => entry.before?.kind === 'directory' && creationSnapshot(entry.path)
          && readdirSync(entry.path).some(name => !recorded.has(join(entry.path, name)) && !ownedLock(join(entry.path, name))));
        if (unrecorded) { for (const entry of manifest.entries) retain(entry, 'unrecorded directory contents'); return; }
        for (const entry of [...manifest.entries].reverse()) if (!metadata.has(entry.path)) {
          // Empty ancestors of the key and lock are optional, and can only be removed after finalization/release.
          if (entry.before.kind === 'directory' && (routinePath.startsWith(entry.path + '/')
            || held && (entry.path === account.security || account.security.startsWith(entry.path + '/')))) deferred.push(entry);
          else remove(entry);
          if (kept.length) return;
        }
        // Keep terminal removals under the registry lock, after every required resource removal succeeded.
        finishRefusalCleanup(ctx, manifest, verify, retain, removed);
      };
      if (existsSync(account.security)) await withRegistryLock(account, clean);
      else clean();
      if (!kept.length) {
        // A new registry lock may appear immediately after release. Empty-directory cleanup is best effort only.
        for (const entry of [...deferred, ...manifest.entries.filter(e => e.path === ctx.staging)]) {
          try { if (!verify(entry)) { rmdirSync(entry.path); removed.push(entry.path); } } catch { /* optional directory */ }
        }
        if (!ownership) ctx.report.vectors = ctx.report.vectors.filter(v => v.name !== 'bootstrap-ownership');
      }
    } catch {
      for (const entry of manifest.entries) if (!removed.includes(entry.path) && !kept.some(row => row.path === entry.path)) retain(entry, 'cleanup unavailable');
    }
    if (kept.length) {
      for (const entry of manifest.entries) if (!removed.includes(entry.path) && !kept.some(row => row.path === entry.path)) retain(entry, 'retained recovery record');
      if (!removed.includes(manifest.logPath) && !kept.some(row => row.path === manifest.logPath)) retain({ path: manifest.logPath }, 'retained creation manifest');
      // Never replace the original refusal with an observation, read or cleanup error.
      try {
        const staging = manifest.entries.find(entry => entry.path === ctx.staging);
        if (!staging || JSON.stringify(creationSnapshot(ctx.staging)) !== JSON.stringify(staging.before)) return;
        writeFileSync(join(ctx.staging, 'cleanup.json'), JSON.stringify({ kept, removed, recovery }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      } catch { /* retain the original run record */ }
    }
  };
}
