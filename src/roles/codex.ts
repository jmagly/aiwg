// Codex command authority is constrained by the OS, never inferred from shell
// text. File patches still reuse the existing role/brief/realpath/HITL resolver.
import type { CompiledAccessRole } from './compile.js';
import type { WorkerExecution } from '../config/worker-parallelism.js';
import { resolveRoleAction } from './action.js';
import { RoleAuthorizationError } from './bundle.js';

export function assertCodexRolePolicy(role: CompiledAccessRole, permissions: WorkerExecution = role.permissions) {
  if (role.gates.includes('low') || permissions.gateRequiredFor?.includes('low')) {
    throw new RoleAuthorizationError(role.name, 'Codex cannot enforce individual read gates with Bash; use a qualified file-tool worker');
  }
}
export function codexCommandDecision(role: CompiledAccessRole, input: Record<string, unknown>) {
  const action = { tool: 'Bash', paths: [] as string[], blastRadius: 'medium' as const, category: 'test.run' };
  const reason = (text: string) => ({ decision: 'deny' as const, reason: `Role '${role.name}': ${text}` });
  if (typeof input.command !== 'string' || !input.command.trim() || input.command.includes('\0')) return { action, decision: reason('malformed Bash command') };
  // A sentinel checks tool, blast-radius and category ceilings, without
  // pretending that an opaque command has a per-file action scope.
  const permitted = resolveRoleAction({ ...role, permissions: { ...role.permissions, allowedPaths: ['**'] } },
    { ...action, paths: ['__os_boundary__'] }, { allowedPaths: ['**'], forbiddenPaths: [] });
  return { action, decision: permitted.decision === 'allow'
    ? { decision: 'allow' as const, reason: `Role '${role.name}': Bash constrained by verified systemd role boundary` }
    : reason(permitted.reason + '; command approval cannot be inferred from shell text') };
}
