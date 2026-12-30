/** Optional YAML brief scope, captured by the existing worker result owners. */
export interface WorkerScope {
  allowedPaths: string[]; forbiddenPaths: string[]; runtimeExcludes: string[];
  scopePolicy: 'warn' | 'reject'; baseRevision?: string; runtimeFiles?: string[];
  snapshot?: Record<string, { type: string; mode: number; digest: string }>;
  scopeCheckError?: string;
  hostRecordFile?: string; hostReceiptRoots?: string[];
}
export const workerRuntimeExcludes: string[];
export function readWorkerScope(brief: string | Buffer): WorkerScope | null;
export function captureWorkerScope(brief: string | Buffer, cwd: string, runtimePaths?: string[]): WorkerScope | null;
export function inspectWorkerScope(scope: WorkerScope | null, cwd: string): {
  scopePolicy?: 'warn' | 'reject'; scopeViolations?: Array<{ path: string; reason: string }>;
  acceptableForIntegration?: boolean; scopeCheckError?: string;
};
