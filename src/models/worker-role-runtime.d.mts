import type { WorkerBoundary } from './worker-invocation-policy.js';
export const roleBoundaryIdentity: string;
export const roleBoundaryControls: string[];
export function workerRolePackageRoot(moduleUrl: string): URL;
export function workerRoleRuntimeBinding(): { script: string; scriptDigest: string; digest: string; files: { name: string; digest: string }[] };
export function workerRoleBoundary(): WorkerBoundary;
