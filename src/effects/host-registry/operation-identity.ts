// Final writers recheck every affected physical identity without opening registry readers under mutation locks.
import { recheckRebindIdentities } from './rebind-validation.js';
import { assertWorkspaceIdentity } from './workspace-identity.mjs';
import { directoryIdentity, sameDirectoryIdentity } from './identity.mjs';
import { resolveProjectAiwgDir } from '../../config/project-artifacts.js';
import type { PreparedOperation } from './operation.js';
export function recheckOperationIdentity(prepared: PreparedOperation): void {
  if (prepared.plan.operation === 'rebind') { recheckRebindIdentities({ plan: prepared.plan, before: prepared.view!.registry, after: prepared.registry, files: prepared.files }); return; }
  for (const affected of prepared.plan.affectedProjects) {
    if (prepared.plan.operation === 'retire' && affected.projectId === prepared.plan.projectId) continue;
    const project = prepared.view?.registry.projects.find(p => p.id === affected.projectId)
      ?? prepared.registry.projects.find(p => p.id === affected.projectId);
    if (!project) throw new Error('HOST_PROJECT_IDENTITY_CHANGED');
    assertWorkspaceIdentity(project);
    if (!sameDirectoryIdentity(project.workspace, directoryIdentity(project.workspace.path))
      || !sameDirectoryIdentity(project.artifactRoot, directoryIdentity(resolveProjectAiwgDir(project.workspace.path)))
      || project.gitDir && !sameDirectoryIdentity(project.gitDir, directoryIdentity(project.gitDir.path))) throw new Error('HOST_PROJECT_IDENTITY_CHANGED');
  }
}
