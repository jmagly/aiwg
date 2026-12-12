export const roleHookVersions: Record<string, readonly string[]>;
export function roleHookVersionReviewed(provider: string, version: string): boolean;
export function roleHookConfigArgs(provider: string, settings: string): string[];
export function workerRoleHookArgs(provider: string, invocation: { roleHookSettingsPath?: string }, permissions?: { roleName?: string }): string[];
export function inlineRoleHookCommand(args: string[], provider: string): { encoded: string; digest: string };
export function stripWorkerRoleHookArgs(args: string[], provider: string): { args: string[]; encoded: string; digest: string };
export function normalizeRoleHookPayload(provider: string, payload: unknown): unknown;
export function roleHookWireOutput(provider: string, decision: { decision: string; reason: string }): object;
