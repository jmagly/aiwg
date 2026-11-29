// Bind the shared generation-fenced owner lock to worker configuration paths.
import { acquireOwnerLock, reclaimOwnerLock, type OwnerLease } from '../utils/owner-lock.mjs';
import { projectControlPath } from './project-artifacts.js';

export type WorkerWriteLease = OwnerLease;
export const workerWriteLock = (project: string): string => projectControlPath(project, 'aiwg.config.apply-lock');

export function acquireWorkerWriteLock(project: string, block = false, proposalDigest?: string): Promise<WorkerWriteLease> {
  return acquireOwnerLock(workerWriteLock(project), block, proposalDigest);
}

export function reclaimWorkerWriteLock(project: string): Promise<WorkerWriteLease> {
  return reclaimOwnerLock(workerWriteLock(project));
}
