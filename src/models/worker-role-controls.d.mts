import type { WorkerExecution } from '../config/worker-parallelism.js';
import type { WorkerInvocationProfile } from './provider-policy.js';
export function workerRoleControlMappings(provider: string, version: string, hookEvidence?: { status: string; [key: string]: unknown }): WorkerInvocationProfile['controls'];
export function claudeWorkerFileTools(sandbox: string, permissions?: WorkerExecution): string;
export function codexWorkerNetworkArgs(permissions?: WorkerExecution): string[];
