// A protected mixed rebind has one bounded use slot per reviewed category, all bound to the same full plan.
import { readFrozenPlan } from '../effects/host-registry/frozen-plan.js';
import { validateRebind } from '../effects/host-registry/rebind-validation.js';
import { hostAction, categoryResources } from '../effects/host-registry/administrative.js';
import { hitlDigest } from './hitl.js';
import type { HitlAction } from './hitl-types.js';
export function administrativeUseDigest(action: HitlAction): string | undefined {
  if (!action.inputDigest) return undefined;
  let material;
  try { material = readFrozenPlan(action.inputDigest); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return action.inputDigest; throw error; }
  if (material.plan.operation !== 'rebind') return action.inputDigest;
  validateRebind(material);
  const affected = material.plan.affectedProjects.find(a => {
    const p = material.before.projects.find(p => p.id === a.projectId)!;
    return p.project === action.repo && a.categories.includes(action.category)
      && hitlDigest(action) === hitlDigest(hostAction(p, action.category, action.inputDigest!, categoryResources(action.category, a.resources)));
  });
  if (!affected) throw new Error('REBIND_ACTION_SCOPE_REFUSED');
  return hitlDigest(action);
}
