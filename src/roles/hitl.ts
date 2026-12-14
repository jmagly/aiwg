// Roles only restrict existing HITL decisions; they never suppress human gates.
import { missingPathGrant } from './missing-grant.js';
import type { HitlAction } from '../policy/hitl-types.js';
import type { CompiledAccessRole } from './compile.js';
export function roleHitlRestriction(role: CompiledAccessRole, action: HitlAction,
  brief: { allowedPaths: string[]; forbiddenPaths: string[] }): { decision: 'deny' | 'escalate'; reason: string } | undefined {
  const refuse = (reason: string) => ({ decision: 'deny' as const, reason: `Role '${role.name}': ${reason}` });
  if (!role.hitlCategories.includes(action.category as never)) return refuse(`HITL category outside role; missing grant: category ${action.category}`);
  for (const path of action.resources) {
    const missing = missingPathGrant(role, path, brief);
    if (missing) return refuse(`path outside role or brief; missing grant: ${missing}`);
  }
  if (action.impact !== 'low' && role.blastRadiusCeiling === 'low'
    || action.impact === 'high' && role.blastRadiusCeiling === 'medium') return refuse(`blast-radius ceiling exceeded; missing grant: ${action.impact}-impact actions (the role allows up to ${role.blastRadiusCeiling})`);
  if (role.gates.includes(action.impact)) return { decision: 'escalate', reason: `Role '${role.name}': gate approval required; missing grant: approval for a ${action.impact}-impact action` };
  return undefined;
}
