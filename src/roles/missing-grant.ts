// Explain which role or brief restriction refused a path. Kept free of policy imports for the HITL resolver.
import { glob } from '../policy/hitl.js';
import type { CompiledAccessRole } from './compile.js';
export interface RoleScope { allowedPaths: string[]; forbiddenPaths: string[] }
/** Say which restriction refused a path, so the reader knows what to ask for and where. */
export function missingPathGrant(role: CompiledAccessRole, path: string, brief: RoleScope): string | undefined {
  // A search checks its starting directory through this placeholder; never show it.
  const shown = JSON.stringify(path.replace(/\/?__aiwg_scope__$/, '') || '.');
  if (brief.forbiddenPaths.some(pattern => glob(pattern, path))) return `path ${shown}, which the brief forbids`;
  const sources = [
    !role.permissions.allowedPaths?.some(pattern => glob(pattern, path)) && 'role',
    !brief.allowedPaths.some(pattern => glob(pattern, path)) && 'brief',
  ].filter(Boolean);
  return sources.length ? `path ${shown} in the ${sources.join(' and the ')}` : undefined;
}
