// Prepare Git hook bytes before asking the existing administrative plan gate.
import { lstatSync, readFileSync, readlinkSync, realpathSync, existsSync,
  mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { administrativeResource, authorizeAdminPlan, type AdminPlanOptions } from '../policy/admin-plan.js';

export interface GitHookReviewOptions extends AdminPlanOptions {
  preview?: (review: unknown) => void;
}

export function hookPathAnchors(file: string): unknown[] {
  const result: unknown[] = [];
  for (let current = file;; current = dirname(current)) {
    try {
      const stat = lstatSync(current, { bigint: true });
      // A Git hook executable may never escape through a link in this path.
      if (stat.isSymbolicLink()) throw new Error(`administrative-hook-symlink: ${current}: ${readlinkSync(current)}`);
      result.push({ path: current, dev: String(stat.dev), ino: String(stat.ino),
        mode: String(stat.mode), real: realpathSync(current) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      result.push({ path: current, missing: true });
    }
    if (dirname(current) === current) return result;
  }
}

export function prepareGitHookInstallation(project: string, hook: string, content: string,
  options: { force?: boolean; append?: boolean } = {}) {
  if (hook !== 'pre-commit' && hook !== 'pre-push') throw new Error('Unsupported Git hook');
  if (!existsSync(join(project, '.git'))) throw new Error('Not a git repository');
  const file = resolve(project, '.git', 'hooks', hook);
  const anchorState = hookPathAnchors(file);
  let before: Buffer | null;
  try { before = readFileSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    before = null;
  }
  if (before !== null && !options.force && !options.append) {
    throw new Error(`Hook ${hook} already exists. Use --force to overwrite or --append to add to existing hook.`);
  }
  if (options.append && before !== null) {
    const text = before.toString('utf8');
    if (text.includes('# AIWG')) throw new Error(`AIWG hook already exists in ${hook}. Use --force to overwrite.`);
    content = `${text}\n\n${content}`;
  }
  const beforeDigest = before === null ? null : `sha256:${createHash('sha256').update(before).digest('hex')}`;
  const plan = { writes: [{ file, beforeDigest, content, mode: 0o755 }], anchors: anchorState };
  return { plan, file, before, anchorState };
}

export async function installReviewedGitHook(project: string, hook: string, content: string,
  options: GitHookReviewOptions & { force?: boolean; append?: boolean }) {
  const prepared = prepareGitHookInstallation(project, hook, content, options);
  const checked = await authorizeAdminPlan(project, 'admin.hooks.install', prepared.plan,
    [administrativeResource(project, prepared.file)], options);
  if (options.dryRun) {
    (options.preview ?? (review => console.log(JSON.stringify(review, null, 2))))({ ...checked, plan: prepared.plan });
    return;
  }
  // No async boundary between the final preimage/ancestor check and these writes.
  if (JSON.stringify(hookPathAnchors(prepared.file)) !== JSON.stringify(prepared.anchorState)) throw new Error('administrative-plan-stale');
  let current: Buffer | null;
  try { current = readFileSync(prepared.file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    current = null;
  }
  if (current === null ? prepared.before !== null : prepared.before === null || !current.equals(prepared.before)) {
    throw new Error('administrative-plan-stale');
  }
  mkdirSync(dirname(prepared.file), { recursive: true });
  writeFileSync(prepared.file, prepared.plan.writes[0].content, 'utf8');
  chmodSync(prepared.file, 0o755);
}
