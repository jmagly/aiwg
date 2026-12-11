// Rollout adapter for meta-admin consumers; all decisions and uses stay in admin-action.
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { administrativeAction, requireAdministrativeAction, type AdminActionAuthority } from './admin-action.js';
import { loadHitlLayers } from './hitl-config.js';
import { hitlDigest } from './hitl.js';

export interface AdminPlanOptions extends AdminActionAuthority { dryRun?: boolean }
export interface AdminFileInput { file: string; before: string | null }

/** A configured ceiling keeps enforcing even after revocation/expiry. The resolver names the refusal. */
export async function administrativeTierConfigured(project: string): Promise<boolean> {
  return (await loadHitlLayers(project)).layers.some(layer => layer.policy?.tiers?.administrative !== undefined || layer.policy?.tiers?.['break-glass'] !== undefined);
}

export function administrativeResource(project: string, file: string): string {
  const resource = relative(resolve(project), resolve(file)).split('\\').join('/');
  if (!resource || resource === '..' || resource.startsWith('../') || isAbsolute(resource)) {
    throw new Error('administrative-resource-outside-project');
  }
  return resource;
}

export async function captureAdminFile(file: string): Promise<AdminFileInput> {
  try { return { file: resolve(file), before: await readFile(file, 'utf8') }; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { file: resolve(file), before: null };
  }
}

export async function recheckAdminFiles(inputs: AdminFileInput[]): Promise<void> {
  for (const input of inputs) {
    if ((await captureAdminFile(input.file)).before !== input.before) throw new Error('administrative-plan-stale');
  }
}

/** Preview exposes the same descriptor consumed immediately before the host's writes. */
export async function authorizeAdminPlan(project: string, category: string, plan: unknown,
  resources: string[], options: AdminPlanOptions = {}) {
  const inputDigest = hitlDigest(plan);
  if (!await administrativeTierConfigured(project)) return { inputDigest, enforced: false };
  const action = await administrativeAction(project, category, inputDigest, resources);
  if (options.dryRun) return { inputDigest, enforced: true, action };
  try {
    const checked = await requireAdministrativeAction(project, category, inputDigest, resources, options);
    return { inputDigest, enforced: true, action, receipt: checked.receipt };
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)} Review with --dry-run; action: ${JSON.stringify(action)}`);
  }
}

/** Consume flag values before command positional parsing. Never prompts or creates grants. */
export function parseAdminPlanOptions(argv: string[]) {
  const args: string[] = [];
  const options: AdminPlanOptions = {};
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag !== '--grant' && flag !== '--authorize') { args.push(flag); continue; }
    const value = argv[++i];
    if (!value || value.startsWith('-') || seen.has(flag)) throw new Error(`${flag} requires one value`);
    seen.add(flag);
    if (flag === '--grant') options.grantId = value;
    else options.digest = value;
  }
  if (seen.size > 1) throw new Error('Supply one authorization selector: --grant ID or --authorize DIGEST');
  return { args, options };
}
