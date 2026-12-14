// Produces read-only adoption descriptions through the existing policy layers and native scope contract.
import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { getConfigPath, validateWorkspaceConfig, type AiwgConfig } from '../config/aiwg-config.js';
import { validateDeliverySettings } from '../config/delivery-validation.js';
import { projectAiwgPath } from '../config/project-artifacts.js';
import { assertAuthorizationGrant } from '../effects/authorization-grant.js';
import { assertDigestOnly } from '../effects/redaction.js';
import { assertEffectSchema } from '../effects/schema.js';
import { auditLegacyPermissions, normalizeLegacyPermissions } from './authorization.js';
import { REPO_ACCESS_MANIFEST_PATHS } from './repo-access.js';
import { loadHitlLayers } from './hitl-config.js';
import { glob, hitlDigest } from './hitl.js';
import { authorizationScope, authorizationScopeDigest, type AuthorizationScopeInput } from './authorization-scope.js';
import { AdoptionInputs } from './authorization-adoption-inputs.js';
import { currentEvidence, inspectAdoptionEvidence, type EvidenceGrant } from './authorization-adoption-evidence.js';
import { finding, filterScope, object, preserve, preserveConfig, restrictedScope, unknownFields, validatePolicyConfig, type Plan } from './authorization-adoption-rules.js';

const KNOWN_ACTIONS = ['read', 'write', 'commit', 'push', 'issue-comment', 'service-action', 'destructive'];
/** Never echo unrecognized values from policy files. */
const named = (action: string) => KNOWN_ACTIONS.includes(action) ? `"${action}"` : '(unrecognized)';
export interface AdoptionPlanOptions {
  evidenceFiles?: string[]; environment?: string; expiresAt?: string; actor?: string; resources?: string[];
  now?: () => string;
}
export async function authorizationAdoptionPlan(target: string, options: AdoptionPlanOptions = {}): Promise<Plan> {
  const projectDir = await realpath(resolve(target));
  const now = (options.now ?? (() => new Date().toISOString()))();
  if (!Number.isFinite(Date.parse(now))) throw new Error('Authorization adoption invalid-clock');
  if (options.expiresAt !== undefined && !(Date.parse(options.expiresAt) > Date.parse(now))) {
    throw new Error('Authorization adoption --expires-at must be a future date and time');
  }
  const inputs = new AdoptionInputs();
  const evidenceFiles = (options.evidenceFiles ?? []).map(file => resolve(file));
  if (evidenceFiles.some(file => /[*?\[\]{}]/.test(file)) || new Set(evidenceFiles).size !== evidenceFiles.length) {
    throw new Error('Authorization adoption evidence paths must be explicit and unique');
  }
  const plan: Plan = {
    schemaVersion: 'aiwg.authorization-adoption-plan.v1', evaluatedAt: now, projectDir, policyDigest: hitlDigest([]),
    evidenceDiscovery: 'Evidence is never discovered automatically; only --evidence-file inputs are inspected.',
    evidenceSelected: evidenceFiles.length,
    digestCoverage: 'The digest covers scope, including workspace targets. Expiry, uses, impact and subjects are displayed separately and are not in that digest. The native tool binds the confirming human; it cannot restrict an executing actor.',
    userPolicy: 'loadHitlLayers loads project and governing workspace policies only; no user HITL policy is loaded.',
    inputs: inputs.inputs, preserved: [], unrepresentable: [], findings: [], proposals: [], grants: [], granted: false,
    configuration: { wouldConvert: [], diagnostics: [], nativeApproval: false,
      recommendation: '`aiwg steward permissions migrate --dry-run` shows what would be converted. `--apply` asks a person in the terminal before it converts old permissions, and does not work under a policy that requires signed approval. Use the proposals in this plan there.' },
  };
  const configs = new Map<string, AiwgConfig>();
  const configByDir = new Map<string, AiwgConfig | null>();
  const readConfig = async (dir: string): Promise<AiwgConfig | null> => {
    if (configByDir.has(dir)) return configByDir.get(dir)!;
    await inputs.read(resolve(dir, '.aiwg-location'), 'artifact-location');
    const local = getConfigPath(dir), copy = projectAiwgPath(dir, 'aiwg.config');
    const kind = dir === projectDir ? 'project-config' : 'policy-layer';
    const localText = await inputs.read(local, kind);
    const copyText = copy === local ? localText : await inputs.read(copy, kind);
    const source = localText === null ? copy : local;
    const text = localText ?? copyText;
    if (text === null) { configByDir.set(dir, null); return null; }
    let cfg: unknown;
    try {
      cfg = JSON.parse(text); validatePolicyConfig(cfg);
      if (validateWorkspaceConfig(cfg.workspace, cfg.repos).length || validateDeliverySettings(cfg).length) throw new Error();
    } catch { throw new Error(`Authorization adoption malformed-policy: config could not be validated (${source})`); }
    if (localText !== null && copyText !== null && localText !== copyText) finding(plan, source, 'config', 'Control and compatibility policy copies conflict.');
    configs.set(source, cfg); configByDir.set(dir, cfg);
    return cfg;
  };
  let loaded: Awaited<ReturnType<typeof loadHitlLayers>>;
  try {
    loaded = await loadHitlLayers(projectDir, { readConfig,
      inspectDirectory: async dir => { await inputs.read(resolve(dir, '.aiwg-location'), 'artifact-location'); },
      readText: async file => (await inputs.read(file, 'policy-layer', true))!,
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Authorization adoption')) throw error;
    throw new Error('Authorization adoption malformed-policy: invalid governing workspace policy');
  }
  if (loaded.projectDir !== projectDir) throw new Error('Authorization adoption requires the project root');
  plan.policyDigest = hitlDigest(loaded.layers);
  const workspaces = new Set([projectDir]);
  for (const layer of loaded.layers) if (isAbsolute(layer.source)) workspaces.add(await realpath(dirname(dirname(layer.source))));
  for (const [source, cfg] of configs) preserveConfig(plan, source, cfg);
  if (!configs.size) preserve(plan, projectDir, 'default', 'With no authorization settings, everything is denied by default.', 'deny');
  preserve(plan, projectDir, 'exclusions', 'Secrets, destructive actions, production and policy overrides can never be approved this way.', 'deny');
  const config = configByDir.get(projectDir) ?? null;
  const manifests: Array<{ source: string; raw: Record<string, any> }> = [];
  const denied: Array<{ target: string; actions: string[] }> = [];
  for (const path of REPO_ACCESS_MANIFEST_PATHS) {
    const source = resolve(projectDir, path);
    const text = await inputs.read(source, 'legacy-manifest');
    if (text === null) continue;
    let raw: unknown;
    try { raw = loadYaml(text); } catch { throw new Error('Authorization adoption malformed-policy: invalid legacy manifest'); }
    if (!object(raw) || !Array.isArray(raw.repos) || (raw.defaultPolicy ?? raw.default_policy ?? 'deny') !== 'deny') throw new Error('Authorization adoption malformed-policy: invalid legacy manifest');
    preserve(plan, source, 'defaultPolicy', 'Anything the old settings do not allow stays denied.', 'deny');
    const unknown = unknownFields(plan, source, raw, ['version', 'defaultPolicy', 'default_policy', 'repos', 'workspace']);
    if (unknown) plan.unrepresentable.push({ source, field: 'manifest', reason: 'Unknown legacy controls are retained; no scope is inferred from this manifest.' });
    for (const [index, repo] of raw.repos.entries()) {
      if (!object(repo) || typeof repo.name !== 'string' || typeof repo.path !== 'string'
        || !Array.isArray(repo.allowed ?? repo.actions ?? repo.permissions)) throw new Error('Authorization adoption malformed-policy: invalid legacy repo entry');
      for (const field of ['denied', 'deny', 'denied_actions']) {
        if (repo[field] === undefined) continue;
        if (!Array.isArray(repo[field]) || !repo[field].every((a: unknown) => typeof a === 'string')) throw new Error('Authorization adoption malformed-policy: invalid legacy deny');
        denied.push({ target: `repo:${repo.name}`, actions: repo[field] });
        preserve(plan, source, `repos[${index}].${field}`, 'Denied actions in the old settings still apply.', 'deny');
      }
      for (const field of ['approval', 'review', 'requireReview']) if (repo[field] !== undefined) preserve(plan, source, `repos[${index}].${field}`, 'Legacy approval or review requirement is retained.');
    }
    manifests.push({ source, raw });
  }
  for (const [source, cfg] of configs) for (const [index, repo] of (cfg.repos ?? []).entries()) {
    const raw = repo as unknown as Record<string, unknown>;
    for (const field of ['denied', 'deny', 'denied_actions']) if (raw[field] !== undefined) {
      if (!Array.isArray(raw[field]) || !raw[field].every(a => typeof a === 'string')) throw new Error('Authorization adoption malformed-policy: invalid denied actions');
      denied.push({ target: `repo:${repo.name}`, actions: raw[field] as string[] });
      preserve(plan, source, `repos[${index}].${field}`, 'Denied actions in the old settings still apply.', 'deny');
    }
  }
  const propose = (source: string, rawScope: AuthorizationScopeInput, subjects: string[], expiresAt: string | undefined,
    maxImpact: 'low' | 'medium', maxUses: number | undefined, needsInput: string[]) => {
    try { assertDigestOnly({ scope: rawScope, subjects, expiresAt }); } catch { finding(plan, source, 'scope', 'Restricted material cannot be displayed or adopted.'); return; }
    if (Object.values(rawScope).flat().some(v => /[*?\[\]{}]/.test(v))) { finding(plan, source, 'scope', 'Wildcards are unclear; name exact values.'); return; }
    if (denied.some(d => rawScope.targets.includes(d.target) && d.actions.some(a => rawScope.verbs.some(verb => glob(a, verb)) || rawScope.categories.some(category => glob(a, category))
      || !['read', 'repo.read', 'repo.edit', 'docs.edit', 'test.run', 'testnet.configure'].includes(a)))) {
      preserve(plan, source, 'scope', 'A proposal was dropped because an old setting denies the same action.', 'deny'); return;
    }
    if (restrictedScope(rawScope)) { preserve(plan, source, 'scope', 'This asks for something excluded or privileged, so it stays behind review.'); return; }
    const narrowed = needsInput.length && !rawScope.resources.length ? rawScope : filterScope(plan, source, rawScope, configs);
    if (!narrowed) return;
    const scope = authorizationScope(narrowed, [...workspaces]);
    if (needsInput.length) {
      plan.proposals.push({ source, status: 'needs-input', needsInput, subjects, scope, maxImpact,
        ...(expiresAt ? { expiresAt } : {}), ...(maxUses === undefined ? {} : { maxUses }) }); return;
    }
    const request = { ...scope, maxImpact, expiresAt: expiresAt!, ...(maxUses === undefined ? {} : { maxUses }) };
    try {
      assertAuthorizationGrant({ apiVersion: 'authorization-grant.aiwg.io/v1', grantId: 'adoption-preview', scope,
        constraints: { reversible: true, maxImpact, exclusions: ['secrets', 'destructive', 'production', 'policy-override'], conditions: [], ...(maxUses === undefined ? {} : { maxUses }) },
        grantedBy: { kind: 'human', id: subjects[0], issuer: 'aiwg-mcp', authenticationRef: 'pending-elicitation' },
        provenance: { provider: 'mcp', sessionId: 'adoption-preview', userTurnDigest: hitlDigest(null) },
        questionDigest: hitlDigest(null), policyVersion: plan.policyDigest, createdAt: now, expiresAt, revocation: { state: 'active' } });
      if (maxUses !== undefined && !Number.isSafeInteger(maxUses)) throw new Error();
    } catch { finding(plan, source, 'scope', 'The approval request would be refused. Check that the names, file paths and expiry are valid.'); return; }
    plan.proposals.push({ source, status: 'requires-reapproval', needsInput: [], subjects, scope,
      expiresAt, maxImpact, ...(maxUses === undefined ? {} : { maxUses }), digest: authorizationScopeDigest(scope),
      request: { tool: 'aiwg_authorization_grant_request', arguments: request } });
  };
  const legacy = (source: string, repos: any[], suppress = false) => {
    for (const [index, repo] of repos.entries()) {
      const where = `repos[${index}]`;
      if (unknownFields(plan, source, repo, ['name', 'path', 'allowed', 'actions', 'permissions', 'provider', 'notes', 'approval', 'review', 'requireReview', 'denied', 'deny', 'denied_actions'], where + '.')) continue;
      for (const action of repo.allowed ?? repo.actions ?? repo.permissions ?? []) {
        if (typeof action !== 'string') throw new Error('Authorization adoption malformed-policy: invalid legacy action');
        if (restrictedScope({ categories: [action], targets: [], environments: [], resources: [], verbs: [] })) { preserve(plan, source, `${where}.actions`, `Old permission ${named(action)} is never proposed; it stays behind review.`); continue; }
        // repo.read's native default verb is read (hitl.ts/hitl-durable.ts). No write -> edit mapping exists.
        if (action !== 'read') { finding(plan, source, `${where}.actions`, `Old permission ${named(action)} has no exact match in the current model.`); continue; }
        if (suppress || repo.approval || repo.review || repo.requireReview) { preserve(plan, source, where, 'This old entry conflicts with another source or requires approval, so nothing is proposed from it.'); continue; }
        const needsInput = ['actor', 'environment', 'expiresAt', 'resources'].filter(field =>
          !({ actor: options.actor, environment: options.environment, expiresAt: options.expiresAt, resources: options.resources?.length }[field]));
        // Directory authorization cannot be silently broadened to a recursive file glob.
        if (!options.resources?.length) plan.unrepresentable.push({ source, field: `${where}.path`, reason: 'Old settings cover a whole folder. Name exact files with --resource; a wildcard is never assumed.' });
        propose(source, { categories: ['repo.read'], targets: [`repo:${repo.name}`], environments: options.environment ? [options.environment] as any : [], resources: options.resources ?? [], verbs: ['read'] },
          options.actor ? [options.actor] : [], options.expiresAt, 'low', 1, needsInput);
      }
    }
  };
  for (const [source, cfg] of configs) if (cfg.repos) {
    if (cfg.authorization) finding(plan, source, 'repos', 'The current authorization settings replace these old repository permissions, so nothing is proposed from them.');
    legacy(source, cfg.repos, !!cfg.authorization);
  }
  for (const { source, raw } of manifests) {
    const conflict = !!config?.repos?.length || manifests.length > 1;
    if (conflict) finding(plan, source, 'repos', 'More than one source describes repository access. Decide which one is right; nothing is proposed from this file.');
    legacy(source, raw.repos, conflict);
  }
  if (config) {
    plan.configuration.diagnostics = (await auditLegacyPermissions(projectDir, config)).map(d => d.code);
    const preferred: AiwgConfig = config.repos?.length ? config : manifests[0] ? { ...config, repos: manifests[0].raw.repos.map((r: any) => ({ ...r, allowed: r.allowed ?? r.actions ?? r.permissions })) } : config;
    if (preferred.repos?.some(repo => repo.allowed?.some((action: string) => !KNOWN_ACTIONS.includes(action)))) {
      finding(plan, manifests[0]?.source ?? projectDir, 'configuration', 'Native legacy normalization rejects unknown actions; no conversion is recommended.');
    } else {
      const normalized = normalizeLegacyPermissions(preferred);
      if (!config.authorization) plan.configuration.wouldConvert = Object.keys(normalized.authorization?.permissions ?? {}).sort();
    }
  }
  const entries: EvidenceGrant[] = [];
  const evidenceIds = new Set<string>();
  for (const file of evidenceFiles) {
    const text = (await inputs.read(file, 'evidence', true))!;
    const id = inputs.identity(file);
    if (evidenceIds.has(id)) throw new Error('Authorization adoption duplicate evidence');
    evidenceIds.add(id);
    const inspected = inspectAdoptionEvidence(plan, file, text);
    if (!inspected) { inputs.unsupported(file); finding(plan, file, 'format', 'Unsupported evidence format; contents and values are not printed.', 'unsupported'); }
    else entries.push(...inspected);
  }
  for (const entry of entries) if (currentEvidence(plan, entry, entries)) {
    const g = entry.grant;
    if (g.scope.targets.some(t => t.startsWith('workspace:') && !workspaces.has(t.slice('workspace:'.length)))) {
      finding(plan, entry.source, 'scope.targets', 'Recorded workspace targets no longer match the governing workspace set.', 'stale'); continue;
    }
    propose(entry.source, g.scope, [g.grantedBy.id], g.expiresAt, g.constraints.maxImpact, g.constraints.maxUses, []);
  }
  if (plan.findings.some(f => !evidenceFiles.includes(f.source) && (f.reason.startsWith('Unknown field') || f.reason.startsWith('Control and compatibility')))) {
    if (plan.proposals.length) finding(plan, projectDir, 'proposals', 'Unknown or conflicting configuration controls prevent safe scope projection.');
    plan.proposals = [];
  }
  await inputs.recheck();
  plan.inputs.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  assertEffectSchema('authorizationAdoptionPlan', plan);
  return plan;
}
/** Plain-language view; --json carries the complete plan. */
export function adoptionPlanSummary(plan: Plan): string {
  const where = (item: { source: string; field: string }) => `${JSON.stringify(item.source)} (${JSON.stringify(item.field)})`;
  const section = (title: string, lines: string[], empty: string) => ['', `${title} (${lines.length})`, ...(lines.length ? lines.map(line => `  - ${line}`) : [`  ${empty}`])];
  const read = plan.inputs.filter(input => input.status !== 'absent');
  const ready = plan.proposals.filter(p => p.status === 'requires-reapproval');
  const waiting = plan.proposals.filter(p => p.status === 'needs-input');
  const flags: Record<string, string> = { actor: '--actor', environment: '--environment', expiresAt: '--expires-at', resources: '--resource' };
  const scope = (p: Plan['proposals'][number]) => `${p.scope!.verbs.join(', ')} on ${p.scope!.targets.filter(t => !t.startsWith('workspace:')).join(', ')}`;
  return [`Authorization adoption plan for ${plan.projectDir}`, 'Nothing was changed and no permission was granted.',
    ...section('Files read', read.map(input => `${JSON.stringify(input.path)}${input.status === 'read' ? '' : ` (${input.status})`}`), 'No configuration was found.'),
    plan.evidenceSelected ? `  Approval evidence files you selected: ${plan.evidenceSelected}.` : '  No approval evidence was selected. Evidence is never searched for; name it with --evidence-file.',
    ...section('Limits that stay in place', plan.preserved.map(item => `${item.kind === 'deny' ? 'Denied' : 'Needs review'}: ${item.reason} ${where(item)}`), 'None found.'),
    ...section('Needs your attention', plan.findings.map(item => `${item.kind}: ${item.reason} ${where(item)}`), 'Nothing unclear or out of date.'),
    ...section('Cannot be carried over', plan.unrepresentable.map(item => `${item.reason} ${where(item)}`), 'None.'),
    ...section('Ready for a person to review and approve', ready.map(p => `${scope(p)}; files: ${p.scope!.resources.join(', ')}; environment: ${p.scope!.environments.join(', ')}; expires: ${p.expiresAt}; uses: ${p.maxUses ?? 'unlimited'}; impact: ${p.maxImpact}; scope digest: ${p.digest}`), 'None.'),
    ...section('Waiting for details from you', waiting.map(p => `${scope(p)}: add ${p.needsInput.map(field => flags[field] ?? field).join(', ')}`), 'None.'),
    '', ...(ready.length ? ['To approve one, ask your agent to send its request from the --json output to aiwg_authorization_grant_request. You confirm it in your AI tool; check that the scope digest matches.'] : []),
    plan.configuration.recommendation].join('\n');
}
