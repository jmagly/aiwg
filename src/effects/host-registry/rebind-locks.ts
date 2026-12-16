// Rebind acquires ordinary config-owner locks after registry and sorted project locks.
import { acquireWorkerWriteLock, reclaimWorkerWriteLock } from '../../config/worker-write.js';
import type { WorkerWriteLease } from '../../config/worker-owner-lock.js';
import type { HostPlan, HostRegistry } from './schema-types.js';
export async function rebindConfigLocks<T>(plan: HostPlan, registry: HostRegistry, run: () => Promise<T>, recovery = false): Promise<T> {
  if (plan.operation !== 'rebind') return run();
  const leases: WorkerWriteLease[] = [];
  try {
    const workspaces = registry.projects.filter(p => plan.affectedProjects.some(a => a.projectId === p.id)).map(p => p.workspace.path).sort();
    for (const workspace of workspaces) {
      try { leases.push(await acquireWorkerWriteLock(workspace)); }
      catch (error) {
        if (!recovery) throw error;
        leases.push(await reclaimWorkerWriteLock(workspace));
      }
    }
    for (const lease of leases) lease.assertOwned();
    return await run();
  } finally { for (const lease of leases.reverse()) await lease.release(); }
}
