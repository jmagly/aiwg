// Remove public recovery metadata before the key, restoring it if any terminal unlink fails.
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export function finishRefusalCleanup(ctx, manifest, verify, retain, removed) {
  const workspace = manifest.entries.find(entry => entry.path === join(ctx.staging, 'workspace.json'));
  const routine = manifest.entries.find(entry => entry.path === ctx.ownership.routine.path);
  const terminal = [workspace, routine].filter(Boolean);
  for (const entry of terminal) {
    const reason = verify(entry);
    if (reason) { retain(entry, reason); return; }
  }
  if (!manifest.logUnchanged()) { retain({ path: manifest.logPath }, 'manifest changed'); return; }
  const metadata = [workspace?.path, manifest.logPath].filter(Boolean);
  const saved = metadata.map(path => ({ path, bytes: readFileSync(path) })), deleted = [];
  try {
    for (const path of metadata) { unlinkSync(path); deleted.push(path); }
    // No fallible required removal follows the routine key. Empty directories are optional.
    if (routine) unlinkSync(routine.path);
    removed.push(...deleted, ...(routine ? [routine.path] : []));
  } catch {
    for (const path of deleted) {
      try { writeFileSync(path, saved.find(entry => entry.path === path).bytes, { flag: 'wx', mode: 0o600 }); }
      catch { retain({ path }, 'recovery metadata restoration failed'); }
    }
    for (const entry of terminal) retain(entry, 'terminal cleanup failed; routine key retained');
    retain({ path: manifest.logPath }, 'retained creation manifest');
  }
}
