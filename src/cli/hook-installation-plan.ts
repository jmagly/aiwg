// Standalone hook installers prepare writes before using the existing administrative adapter.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { administrativeTierConfigured, authorizeAdminPlan, type AdminPlanOptions } from '../policy/admin-plan.js';
import { deploymentAuthorized } from './deployment-authorization-context.js';
import { hookPathAnchors } from './git-hook-plan.js';

const hooks = new AsyncLocalStorage<boolean>();
export const hooksAuthorized = (): boolean => hooks.getStore() === true;
export const withAuthorizedHooks = <T>(work: () => T): T => hooks.run(true, work);
export interface HookInstallationOptions extends AdminPlanOptions { authorizationProject?: string }
export interface PlannedHookWrite {
  file: string;
  content?: string | Buffer;
  mode?: number;
  operation?: 'merge-hooks' | 'record-ownership' | 'backup' | 'delete';
}
const digest = (bytes: string | Buffer) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
async function state(file: string) {
  try { return digest(await readFile(file)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

export async function authorizeHookInstallation(project: string, operation: string, writes: PlannedHookWrite[],
  options: HookInstallationOptions = {}, inputs?: unknown): Promise<boolean> {
  if (deploymentAuthorized() || hooks.getStore()) return false;
  project = resolve(options.authorizationProject ?? project);
  if (!await administrativeTierConfigured(project)) return false;
  const planned = [];
  for (const write of writes) {
    const file = resolve(write.file);
    planned.push({ file, anchors: hookPathAnchors(file), before: await state(file), operation: write.operation ?? 'write',
      ...(write.content === undefined ? {} : { contentDigest: digest(write.content) }),
      ...(write.mode === undefined ? {} : { mode: write.mode }) });
  }
  const plan = { operation, inputs, writes: planned };
  const checked = await authorizeAdminPlan(project, 'admin.hooks.install', plan, ['hook-installation'], options);
  if (options.dryRun) console.log(JSON.stringify({ ...checked, plan }, null, 2));
  else for (const write of planned) {
    if (await state(write.file) !== write.before || JSON.stringify(hookPathAnchors(write.file)) !== JSON.stringify(write.anchors)) throw new Error('administrative-plan-stale');
  }
  return true;
}
