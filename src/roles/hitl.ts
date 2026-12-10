// Roles only restrict existing HITL decisions; they never suppress human gates.
import { glob } from '../policy/hitl.js';
import type { HitlAction } from '../policy/hitl-types.js';
import type { CompiledAccessRole } from './compile.js';
export function roleHitlRestriction(role: CompiledAccessRole, action: HitlAction,
  brief: { allowedPaths: string[]; forbiddenPaths: string[] }): { decision: 'deny' | 'escalate'; reason: string } | undefined {
  const refuse = (reason: string) => ({ decision: 'deny' as const, reason: `Role '${role.name}': ${reason}` });
  if (!role.hitlCategories.includes(action.category as never)) return refuse('HITL category outside role');
  if (action.resources.some(path => !role.permissions.allowedPaths?.some(pattern => glob(pattern, path))
    || !brief.allowedPaths.some(pattern => glob(pattern, path)) || brief.forbiddenPaths.some(pattern => glob(pattern, path)))) return refuse('path outside role or brief');
  if (action.impact !== 'low' && role.blastRadiusCeiling === 'low'
    || action.impact === 'high' && role.blastRadiusCeiling === 'medium') return refuse('blast-radius ceiling exceeded');
  if (role.gates.includes(action.impact)) return { decision: 'escalate', reason: `Role '${role.name}': gate approval required` };
  return undefined;
}
