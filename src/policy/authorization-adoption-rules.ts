// Preserves policy controls and subtracts denied or review-gated resources from candidate scopes.
import { validateAuthorization } from './authorization.js';
import { validateHitlPolicy } from './hitl-validation.js';
import { policyPath, secretPath } from './hitl-check.js';
import { glob } from './hitl.js';
import type { AiwgConfig } from '../config/aiwg-config.js';
import type { AuthorizationAdoptionPlan } from './hitl-schema-types.js';
import type { AuthorizationScopeInput } from './authorization-scope.js';
export type Plan = AuthorizationAdoptionPlan;
export const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
export function finding(plan: Plan, source: string, field: string, reason: string, kind: Plan['findings'][number]['kind'] = 'ambiguous') {
  plan.findings.push({ source, field, reason, kind });
}
export function preserve(plan: Plan, source: string, field: string, reason: string, kind: 'deny' | 'review-gate' = 'review-gate') {
  plan.preserved.push({ source, field, reason, kind });
}
export function unknownFields(plan: Plan, source: string, value: Record<string, unknown>, known: string[], prefix = ''): boolean {
  const fields = Object.keys(value).filter(key => !known.includes(key));
  for (const field of fields) {
    finding(plan, source, prefix + field, 'Unknown field; its value is not interpreted or printed.');
    plan.unrepresentable.push({ source, field: prefix + field, reason: 'Unknown control is retained without interpreting its value.' });
    if (/deny|denied|exclud|review|approval/i.test(field)) preserve(plan, source, prefix + field,
      'Unknown deny, exclusion or review control remains a gate.', /deny|denied|exclud/i.test(field) ? 'deny' : 'review-gate');
  }
  return fields.length > 0;
}
export function validatePolicyConfig(value: unknown): asserts value is AiwgConfig {
  if (!object(value)) throw new Error('malformed-policy');
  if (value.delivery !== undefined) {
    const delivery = value.delivery;
    if (!object(delivery) || delivery.mode !== undefined && !['direct', 'feature-branch', 'pr-required'].includes(delivery.mode)
      || delivery.require_ci_green !== undefined && typeof delivery.require_ci_green !== 'boolean'
      || delivery.force_push_policy !== undefined && !['never', 'own-branch-only', 'allowed', 'main-only-blocked'].includes(delivery.force_push_policy)) throw new Error('malformed-policy');
    for (const field of ['signing', 'release_signing']) if (delivery[field] !== undefined && (!object(delivery[field])
      || delivery[field].enforce !== undefined && !['commits', 'tags', 'all'].includes(delivery[field].enforce))) throw new Error('malformed-policy');
  }
  const model = value.authorization;
  if (model !== undefined) {
    if (!object(model) || !object(model.permissions) || !object(model.resources) || !object(model.roles)
      || !Array.isArray(model.assignments)) throw new Error('malformed-policy');
    for (const p of Object.values(model.permissions)) if (!object(p) || !Array.isArray(p.actions)
      || !p.actions.length || !p.actions.every(v => typeof v === 'string') || !Array.isArray(p.resource_types)
      || !p.resource_types.length || !p.resource_types.every(v => typeof v === 'string') || p.effect !== undefined && !['allow', 'deny'].includes(p.effect)) throw new Error('malformed-policy');
    for (const r of Object.values(model.resources)) if (!object(r) || typeof r.type !== 'string' || typeof r.value !== 'string') throw new Error('malformed-policy');
    for (const r of Object.values(model.roles)) if (!object(r) || !Array.isArray(r.permissions)
      || !r.permissions.every(v => typeof v === 'string') || r.inherits !== undefined && !Array.isArray(r.inherits)
      || r.boundaries !== undefined && !Array.isArray(r.boundaries)) throw new Error('malformed-policy');
    for (const a of model.assignments) if (!object(a) || !Array.isArray(a.subjects) || !Array.isArray(a.roles)
      || !object(a.scope) || !Array.isArray(a.scope.resources)) throw new Error('malformed-policy');
    if (validateAuthorization(model as any).some(d => d.severity === 'error') || validateHitlPolicy(model.hitl).length) throw new Error('malformed-policy');
  }
}
export function preserveConfig(plan: Plan, source: string, config: AiwgConfig) {
  preserve(plan, source, 'authorization.default_effect', 'Anything not allowed stays denied.', 'deny');
  const model = config.authorization;
  if (model) {
    unknownFields(plan, source, model as unknown as Record<string, unknown>, ['version', 'default_effect', 'resources', 'permissions', 'roles', 'assignments', 'hitl', 'boundaries', 'provider_mappings'], 'authorization.');
    for (const [id, p] of Object.entries(model.permissions)) {
      unknownFields(plan, source, p as unknown as Record<string, unknown>, ['actions', 'resource_types', 'effect', 'description'], `authorization.permissions.${id}.`);
      if (p.effect === 'deny') preserve(plan, source, `authorization.permissions.${id}`, 'Explicit deny; overlapping proposals are removed.', 'deny');
    }
    for (const [id, role] of Object.entries(model.roles)) unknownFields(plan, source, role as unknown as Record<string, unknown>,
      ['permissions', 'inherits', 'boundaries', 'description'], `authorization.roles.${id}.`);
    for (const [index, assignment] of model.assignments.entries()) {
      if (!assignment.expires_at) finding(plan, source, `authorization.assignments[${index}].expires_at`, 'Missing expiry is ambiguous, not current evidence.');
      else if (Date.parse(assignment.expires_at) <= Date.parse(plan.evaluatedAt)) finding(plan, source,
        `authorization.assignments[${index}].expires_at`, 'Assignment expired.', 'stale');
    }
    for (const [id] of Object.entries(model.boundaries ?? {})) {
      plan.unrepresentable.push({ source, field: `authorization.boundaries.${id}`, reason: 'RBAC boundaries cannot be encoded by the native standard grant request; retained as configuration.' });
    }
    if (model.assignments.length) plan.unrepresentable.push({ source, field: 'authorization.assignments', reason: 'Subject, role and condition bindings cannot be encoded by the native scope-only grant request; existing assignments are retained.' });
  }
  const hitl = model?.hitl;
  if (hitl) {
    const now = Date.parse(plan.evaluatedAt);
    if (!hitl.enabled || now >= Date.parse(hitl.expiresAt) || now < Date.parse(hitl.reviewedAt)
      || now - Date.parse(hitl.reviewedAt) >= hitl.maxAgeSeconds * 1000) finding(plan, source,
        'authorization.hitl', 'Governing policy is revoked, expired or outside its review window.', 'stale');
    for (const [name, profile] of Object.entries(hitl.profiles)) if (now >= Date.parse(profile.expiresAt)) finding(plan,
      source, `authorization.hitl.profiles.${name}.expiresAt`, 'Profile expired.', 'stale');
    hitl.deny.forEach((_, i) => preserve(plan, source, `authorization.hitl.deny[${i}]`, 'Explicit HITL deny remains in force.', 'deny'));
    hitl.requireReview.forEach((_, i) => preserve(plan, source, `authorization.hitl.requireReview[${i}]`, 'Native grants cannot bypass required review.'));
    for (const field of ['enabled', 'reviewedAt', 'maxAgeSeconds', 'expiresAt', 'tiers'] as const) {
      if (hitl[field] !== undefined) preserve(plan, source, `authorization.hitl.${field}`, 'HITL enablement, freshness, expiry and tier ceilings remain in force.');
    }
  }
  for (const field of Object.keys(config.delivery ?? {})) { preserve(plan, source, `delivery.${field}`, 'Delivery routing, CI, force-push and signing requirements are retained.');
  }
  if (config.repo_maintainer?.tiers) preserve(plan, source, 'repo_maintainer.tiers', 'Compatibility tiers require review; they are not standard native grant scopes.');
}
const gated = /(?:^|[^a-z0-9])(?:push|commit|merge|issue[.-]comment|service[.-]action|secrets?|credentials?|tokens?|production|prod|destructive|delete|destroy|exfiltration|policy[.-]override|admin)(?:$|[^a-z0-9])/i;
export function restrictedScope(scope: AuthorizationScopeInput): boolean {
  return Object.values(scope).flat().some(value => gated.test(value))
    || scope.resources.some(secretPath)
    || (!scope.categories.every(c => c === 'repo.read') && scope.resources.some(path => policyPath(path)
      || /(^|\/)(\.aiwg-location|CLAUDE\.local\.md)$/.test(path)));
}
export function filterScope(plan: Plan, source: string, scope: AuthorizationScopeInput, configs: Map<string, AiwgConfig>): AuthorizationScopeInput | undefined {
  if (restrictedScope(scope)) { preserve(plan, source, 'scope', 'Risky, privileged, production or secret scope requires its existing review gate.'); return; }
  const resources = scope.resources.filter(resource => {
    for (const [policySource, cfg] of configs) {
      // Conservatively retain every explicit RBAC deny, including ones whose assignment cannot be projected.
      if (Object.values(cfg.authorization?.permissions ?? {}).some(p => p.effect === 'deny'
        && p.actions.some(action => scope.verbs.some(v => glob(action, v)) || scope.categories.some(c => glob(action, c))
          || !['read', 'repo.read', 'repo.edit', 'docs.edit', 'test.run', 'testnet.configure'].includes(action)))) {
        preserve(plan, policySource, 'authorization.permissions', 'Removed candidate overlap with an explicit RBAC deny.', 'deny'); return false;
      }
      const h = cfg.authorization?.hitl;
      if (!h) continue;
      const blocked = [...h.deny, ...h.requireReview].some(s => (!s.categories || s.categories.some(c => scope.categories.some(value => value === c)))
        && (!s.repos || s.repos.some(r => scope.targets.includes(`repo:${r}`)))
        && (!s.environments || s.environments.some(e => scope.environments.some(value => value === e)))
        && (!s.resources || s.resources.some(p => glob(p, resource))));
      if (blocked) { preserve(plan, policySource, 'authorization.hitl', 'Removed candidate resource overlapping a deny or mandatory review selector.'); return false; }
      const now = Date.parse(plan.evaluatedAt);
      if (!h.enabled || now >= Date.parse(h.expiresAt) || now < Date.parse(h.reviewedAt)
        || now - Date.parse(h.reviewedAt) >= h.maxAgeSeconds * 1000) {
        finding(plan, policySource, 'authorization.hitl', 'Disabled, expired or stale governing policy prevents a ready proposal.', 'stale'); return false;
      }
    }
    return true;
  });
  return resources.length ? { ...scope, resources } : undefined;
}
