// A protected run record, rather than a workspace name, owns bootstrap leftovers and their recovery.
import { existsSync, readdirSync, readFileSync, writeFileSync, appendFileSync, constants } from 'node:fs';
import { join } from 'node:path';
import { impl, requireCase } from './qualification-api.mjs';
import { hash } from './qualification-evidence.mjs';
export async function workspaceOwnership(options, view, identity) {
  const { checkedFile, accountPaths, checkedAncestors } = await impl('effects/host-registry/files.mjs');
  const { sameDirectoryIdentity } = await impl('effects/host-registry/identity.mjs');
  const { objectDigest } = await impl('effects/host-registry/operation.js');
  const found = [];
  for (const entry of readdirSync(options['evidence-dir'], { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('run-')) continue;
    const directory = join(options['evidence-dir'], entry.name), path = join(directory, 'workspace.json');
    if (!existsSync(path)) continue;
    const paths = accountPaths(), recheck = checkedAncestors(directory, paths.account.uid);
    const record = JSON.parse(checkedFile(path, paths.account.uid, 65536)); recheck();
    if (record.createdBy === 'aiwg-piv-qualification' && record.workspace?.path === options.workspace) {
      requireCase(sameDirectoryIdentity(record.workspace, identity), 'PIV_WORKSPACE_RECOVERY_REQUIRED');
      found.push({ ...record, directory });
    }
  }
  requireCase(found.length <= 1, 'PIV_WORKSPACE_RECOVERY_REQUIRED');
  if (!found.length) return null;
  const record = found[0], project = view?.registry.projects.find(p => p.workspace.path === options.workspace);
  const { path: _path, ...physical } = identity;
  requireCase(record.projectId === `project-${objectDigest(physical).slice(7, 62)}` && typeof record.projectScope === 'string'
    && record.projectScope.startsWith('piv-qualification-') && typeof record.routine?.id === 'string' && record.routine.id.startsWith('piv-routine-'),
  'PIV_WORKSPACE_RECOVERY_REQUIRED');
  const routineRefs = new Set([record.routine.id, ...(view?.registry.providers ?? []).filter(p => p.publicSpkiDer === record.routine.publicKey
    || p.kind === 'file' && p.path === record.routine.path).map(p => p.id)]);
  const other = view?.registry.projects.some(p => p.id !== project?.id && (Object.values(p.routine).some(r => routineRefs.has(r?.providerRef))
    || p.approvals.concat(p.retiredApprovals).some(a => routineRefs.has(a.providerRef))));
  requireCase(!other && (!project || project.id === record.projectId && project.project === record.projectScope
    && project.tenant === 'local' && Object.values(project.routine).every(r => r?.providerRef === record.routine.id)
    && project.approvals.concat(project.retiredApprovals).every(a => a.providerRef === record.providerId)), 'PIV_WORKSPACE_RECOVERY_REQUIRED');
  const routine = view?.registry.providers.find(p => p.id === record.routine.id);
  requireCase(!routine || routine.kind === 'file' && routine.path === record.routine.path && routine.publicSpkiDer === record.routine.publicKey,
    'PIV_WORKSPACE_RECOVERY_REQUIRED');
  const config = join(options.workspace, '.aiwg/aiwg.config');
  requireCase(!existsSync(config) || hash(readFileSync(config)) === record.configDigest, 'PIV_WORKSPACE_RECOVERY_REQUIRED');
  return record;
}
export function recordWorkspaceOwnership(ctx, record) {
  writeFileSync(join(ctx.staging, 'workspace.json'), JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}
export function recordBootstrapProgress(ctx, resource) {
  appendFileSync(join(ctx.staging, 'bootstrap-progress.jsonl'), JSON.stringify(resource) + '\n', {
    mode: 0o600, flag: constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW });
}
export function recoveryMessage(code) {
  if (code === 'PIV_INVALIDATION_SET_GREW') return 'A later write would invalidate a qualification outside the consented set (including a replacement record). No such write was authorized; restart and review the new invalidation list.';
  if (code === 'PIV_ADMINISTRATIVE_GRANT_REQUIRED') return 'The qualification reference was not replaced. Every consuming project requires its normal aiwg effect keys register administrative grant step for admin.effect-keys.write. This terminal-only qualification runner cannot apply those grants; retain the staged evidence for administrative review and leave the existing qualification in place.';
  if (code === 'PIV_ROUTINE_RECOVERY_REQUIRED') return 'Restore the run-owned routine key from its protected backup, or inspect and retire its project through the reviewed writer; retain the run evidence and retry in a new empty workspace.';
  return code === 'PIV_WORKSPACE_RECOVERY_REQUIRED'
    ? 'Resume with the original evidence directory containing workspace.json and no shared routine source; otherwise inspect and retire the old workspace through aiwg effect keys retire before using a new empty directory.'
    : 'Inspect the existing provider and restore the exact reviewed Python, ykman and libykcs11 files and dependencies pinned by its tool IDs. Hardware tools have no in-place repin command; rebind --repin-tool only repins the OS native credential tool. If restoration is impossible, retire conflicting consumers and provider authority through the reviewed public writers, then register new tool IDs and qualify a new provider.';
}
