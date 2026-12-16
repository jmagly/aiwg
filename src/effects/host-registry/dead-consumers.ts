// Shared writes name an explicit authority-reducing retirement instead of silently dropping a dead consumer.
import { retirementSiblings } from './retirement-authority.js';
import { observeRetirement } from './retirement.js';
import { hitlDigest } from '../../policy/hitl.js';
import { shellCommand } from './arguments.js';
import type { HostProject, HostRegistry } from './schema-types.js';
export function refuseDeadConsumers(projects: HostProject[], registryDigest: string, registry: HostRegistry): void {
  for (const project of projects) {
    let reason: string;
    try { reason = observeRetirement(project); } catch (error) {
      if (error instanceof Error && error.message.startsWith('RETIREMENT_DEATH_NOT_PROVED')) continue;
      throw error;
    }
    const sibling = retirementSiblings(project, registry)[0];
    const argv = ['aiwg', 'effect', 'keys', 'retire', '--project-id', project.id, '--expected-record-digest', hitlDigest(project),
      '--expected-registry-digest', registryDigest, '--reason', reason === 'workspace-absent' ? 'deleted worktree; end its local authority' : 'expired root; end its local authority',
      ...(sibling ? ['--authorization-project-id', sibling.id, '--dry-run'] : ['--interactive'])];
    const prerequisite = sibling ? ` Existing admin.effect-keys.write authority in sibling ${sibling.id}'s ledger is required.` : ' No sibling authority survives; foreground terminal consent is required.';
    throw new Error(`DEAD_SHARED_CONSUMER: ${project.id}. Run ${shellCommand(argv)}.${prerequisite} After retirement, prepare a fresh ordinary renewal proposal.`);
  }
}
