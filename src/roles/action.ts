// Role restrictions narrow the existing default-deny RBAC evaluator; they never issue approval.
import { isAbsolute, relative, resolve } from 'node:path';
import { evaluateAuthorization, type AuthorizationConfig } from '../policy/authorization.js';
import { canonicalHitlAction } from '../policy/hitl-check.js';
import { validHitlAction } from '../policy/hitl-validation.js';
import { blastRadii, type BlastRadius, type CompiledAccessRole } from './compile.js';
import { missingPathGrant, type RoleScope } from './missing-grant.js';
export interface RoleAction {
  tool: string; paths: string[]; blastRadius: BlastRadius; category?: string;
}
export function resolveRoleAction(role: CompiledAccessRole, action: RoleAction,
  brief: RoleScope) {
  const refuse = (reason: string) => ({ decision: 'deny' as const, reason: `Role '${role.name}': ${reason}` });
  if (!blastRadii.includes(action.blastRadius) || !action.paths.length) return refuse('invalid action scope');
  if (blastRadii.indexOf(action.blastRadius) > blastRadii.indexOf(role.blastRadiusCeiling)) return refuse(`blast-radius ceiling exceeded; missing grant: ${action.blastRadius}-impact actions (the role allows up to ${role.blastRadiusCeiling})`);
  if (action.category && !role.hitlCategories.includes(action.category as never)) return refuse(`HITL category outside role; missing grant: category ${action.category}`);
  // RBAC's existing action matching handles tool allow/deny, including deny precedence.
  const model: AuthorizationConfig = { version: '1', default_effect: 'deny',
    resources: { worker: { type: 'worker', value: 'worker' } },
    permissions: {
      allow: { actions: role.permissions.allowTools ?? [], resource_types: ['worker'] },
      deny: { actions: role.permissions.denyTools ?? [], resource_types: ['worker'], effect: 'deny' },
    }, roles: { access: { permissions: ['allow', 'deny'] } },
    assignments: [{ id: role.name, subjects: [{ kind: 'workload', id: 'worker' }], roles: ['access'], scope: { resources: ['worker'] } }] };
  if (!evaluateAuthorization(model, { subjects: [{ kind: 'workload', id: 'worker' }], action: action.tool, resource: 'worker' }).allowed) {
    return refuse(`tool ${action.tool} is outside role permissions; missing grant: tool ${action.tool}`);
  }
  for (const path of action.paths) {
    if (!path || isAbsolute(path) || path.includes('\\') || path.includes('\0')
      || path.split('/').some(part => part === '..' || part === '.' || !part)) return refuse('path outside role or brief');
    const missing = missingPathGrant(role, path, brief);
    if (missing) return refuse(`path outside role or brief; missing grant: ${missing}`);
  }
  return { decision: role.gates.includes(action.blastRadius) ? 'escalate' as const : 'allow' as const,
    reason: `Role '${role.name}': ${role.gates.includes(action.blastRadius) ? `gate approval required; missing grant: approval for a ${action.blastRadius}-impact action` : 'within role and brief'}` };
}
/** Resolve symlinks, including existing ancestors of new paths, before the same resolver. */
export async function checkRoleAction(workdir: string, role: CompiledAccessRole, action: RoleAction,
  brief: RoleScope) {
  const descriptor = { category: 'repo.read', repo: 'role-check', environment: 'local', resources: action.paths, reversible: true, impact: 'low' };
  const refuse = () => ({ decision: 'deny' as const, reason: `Role '${role.name}': path outside role or brief` });
  if (!validHitlAction(descriptor)) return refuse();
  let canonical: unknown;
  try { canonical = await canonicalHitlAction(workdir, descriptor); }
  catch { return refuse(); }
  if (!canonical) return refuse();
  const paths = (canonical as { resources: string[] }).resources;
  // Keep input spelling restrictions as well as resolved target restrictions.
  const lexical = resolveRoleAction(role, { ...action, paths: action.paths.map(path => relative(workdir, resolve(workdir, path))) }, brief);
  return lexical.decision === 'deny' ? lexical : resolveRoleAction(role, { ...action, paths }, brief);
}
