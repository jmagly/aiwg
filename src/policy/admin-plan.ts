// Rollout adapter for meta-admin consumers; all decisions and uses stay in admin-action.
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { administrativeAction, requireAdministrativeAction, type AdminActionAuthority } from './admin-action.js';
import { loadHitlLayers } from './hitl-config.js';
import { hitlDigest } from './hitl.js';
import { userInfo } from 'node:os';
import { isInteractive } from '../cli/env.js';
import { askConsent, createPromptInterface } from '../cli/prompt-utils.js';

export interface AdminPlanOptions extends AdminActionAuthority {
  dryRun?: boolean;
  /** Always require direct consent, even without an administrative policy ceiling. */
  requireApproval?: boolean;
  signal?: AbortSignal;
}
export interface AdminPlanApproval {
  method: 'terminal' | 'administrative';
  actor: string;
  at: string;
  inputDigest: string;
  receipt?: { file: string; effectId: string };
}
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
  const configured = await administrativeTierConfigured(project);
  if (!configured && !options.requireApproval) return { inputDigest, enforced: false };
  const action = await administrativeAction(project, category, inputDigest, resources);
  if (!configured) {
    if (options.dryRun) return { inputDigest, enforced: true, action };
    // A digest selects reviewed input; neither it nor --yes proves human consent.
    if (options.digest !== undefined && options.digest !== inputDigest) throw new Error('administrative-digest-mismatch');
    if (options.grantId || options.digest || !isInteractive()) {
      throw new Error('Administrative approval required. Review the change and digest; confirm in a terminal or configure an administrative ceiling and request a signed grant through native MCP confirmation.');
    }
    const prompt = createPromptInterface();
    try {
      const consent = await askConsent(prompt, `Approve ${category} (${inputDigest})? [y/N] `, undefined, options.signal);
      if (consent.kind !== 'answered' || !consent.value) throw new Error('Administrative approval declined or unavailable');
    } finally { prompt.close(); }
    const approval: AdminPlanApproval = { method: 'terminal', actor: userInfo().username,
      at: new Date().toISOString(), inputDigest };
    return { inputDigest, enforced: true, action, approval };
  }
  if (options.dryRun) return { inputDigest, enforced: true, action };
  try {
    const checked = await requireAdministrativeAction(project, category, inputDigest, resources, options);
    const approval: AdminPlanApproval = { method: 'administrative', actor: 'signed-grant (see receipt)',
      at: new Date().toISOString(), inputDigest, receipt: checked.receipt };
    return { inputDigest, enforced: true, action, receipt: checked.receipt, approval };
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
