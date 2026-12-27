// Refusal cleanup removes unchanged exclusive creations individually, preserving registry consumers and recovery records.
import { unlinkSync, rmdirSync, existsSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { impl } from './qualification-api.mjs';
import { creationSnapshot } from './qualification-creation.mjs';
export function refusedAdoptionCleanup(ctx, ownership, manifest) {
  return async () => {
    const kept = [], removed = [];
    const recovery = 'Keep the listed paths and this run record. Inspect registry consumers and changed files; retire enrolled authority through the reviewed public writers before removing any leftovers, then retry with a new empty workspace.';
    const retain = (entry, reason) => kept.push({ path: entry.path, reason });
    try {
      const { accountPaths } = await impl('effects/host-registry/files.mjs');
      const { withRegistryLock, readUnlocked, pendingJournal } = await impl('effects/host-registry/store.mjs');
      const { sameFilesystemIdentity, directoryIdentity, sameDirectoryIdentity } = await impl('effects/host-registry/identity.mjs');
      const account = accountPaths();
      const clean = () => {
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
        const metadata = new Set([ctx.staging, join(ctx.staging, 'workspace.json')]);
        const remove = entry => {
          for (let parent = dirname(entry.path); parent !== dirname(parent); parent = dirname(parent)) {
            const expected = manifest.entries.find(row => row.path === parent);
            if (expected && JSON.stringify(creationSnapshot(parent)) !== JSON.stringify(expected.before)) return retain(entry, 'ancestor changed');
          }
          const live = creationSnapshot(entry.path);
          if (!entry.before || JSON.stringify(live) !== JSON.stringify(entry.before)) return retain(entry, 'changed, missing or unsafe');
          try {
            if (entry.before.kind === 'directory') rmdirSync(entry.path); else unlinkSync(entry.path);
            removed.push(entry.path);
          } catch { retain(entry, 'not empty or removal failed'); }
        };
        if (referenced) { for (const entry of manifest.entries) retain(entry, 'registry ownership or pending transaction'); return; }
        const recorded = new Set([...manifest.entries.map(e => e.path), manifest.logPath]);
        const unrecorded = manifest.entries.some(entry => entry.before?.kind === 'directory' && creationSnapshot(entry.path)
          && readdirSync(entry.path).some(name => !recorded.has(join(entry.path, name))));
        if (unrecorded) { for (const entry of manifest.entries) retain(entry, 'unrecorded directory contents'); return; }
        for (const entry of [...manifest.entries].reverse()) if (!metadata.has(entry.path)) remove(entry);
        if (kept.length) return;
        // The manifest log is bookkeeping: verify its own exclusive inode and exact appended bytes before unlinking it.
        if (!manifest.logUnchanged()) { retain({ path: manifest.logPath }, 'manifest changed'); return; }
        for (const entry of manifest.entries.filter(e => e.path === join(ctx.staging, 'workspace.json'))) remove(entry);
        if (kept.length) return;
        unlinkSync(manifest.logPath); removed.push(manifest.logPath);
        for (const entry of manifest.entries.filter(e => e.path === ctx.staging)) remove(entry);
        if (!kept.length && !ownership) ctx.report.vectors = ctx.report.vectors.filter(v => v.name !== 'bootstrap-ownership');
      };
      if (existsSync(account.security)) await withRegistryLock(account, clean);
      else clean();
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
