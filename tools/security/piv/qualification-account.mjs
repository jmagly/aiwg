// Refuse reused authority before any terminal/device work; only this run may bootstrap its workspace.
import { readdirSync } from 'node:fs';
import { impl, requireCase } from './qualification-api.mjs';
import { protectedDirectory } from './qualification-evidence.mjs';
import { refuse } from './qualification-input.mjs';
export async function freshWorkspace(options) {
  const { resolveProjectAiwgDir } = await impl('config/project-artifacts-runtime.mjs');
  requireCase(resolveProjectAiwgDir(options.workspace) === options.workspace + '/.aiwg', 'PIV_LOCAL_ARTIFACT_ROOT_REQUIRED');
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { directoryIdentity, sameFilesystemIdentity } = await impl('effects/host-registry/identity.mjs');
  const { assertWorkspaceNotRetired } = await impl('effects/host-registry/retired-workspace.js');
  const view = await readJevRegistry(), identity = directoryIdentity(options.workspace);
  if (view) assertWorkspaceNotRetired(view.registry, identity);
  const enrolled = view?.registry.projects.some(p => p.workspace.path === options.workspace || sameFilesystemIdentity(p.workspace, identity));
  const { workspaceOwnership } = await import('./qualification-recovery.mjs');
  const record = await workspaceOwnership(options, view, identity);
  if (!enrolled && readdirSync(options.workspace).length === 0 && !record) return null;
  requireCase(record, 'PIV_WORKSPACE_RECOVERY_REQUIRED');
  return record;
}
export async function qualificationAccount(options) {
  const { qualificationAccount: check } = await impl('effects/host-registry/hardware-account.js');
  let account, paths;
  try { ({ account, paths } = check()); } catch { refuse('PIV_QUALIFICATION_ACCOUNT_REQUIRED'); }
  for (const path of [options.workspace, options['evidence-dir']]) {
    if (!path.startsWith(account.homedir + '/') || path === paths.security || path.startsWith(paths.security + '/')
      || paths.security.startsWith(path + '/')) refuse('PIV_QUALIFICATION_ACCOUNT_REQUIRED');
    protectedDirectory(path, account.uid);
  }
  const evidence = options['evidence-dir'];
  if (evidence === options.workspace || evidence.startsWith(options.workspace + '/') || options.workspace.startsWith(evidence + '/')) refuse('PIV_QUALIFICATION_ACCOUNT_REQUIRED');
  await freshWorkspace(options);
  return account;
}
