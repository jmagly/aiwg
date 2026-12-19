import { assertWritersReady } from './writer-processes.js';
import { retirementConsumers } from './retirement-authority.js';
import { withTrustMaintenance, maintenanceContext, maintenancePlan } from './trust-maintenance.js';
import { persistOperationProposal } from './proposal.js';
// Receipts are consumed by the existing administrative owner before any host or control mutation lock.
import { recheckOriginalReceipts } from './recovery-authority.js';
import type { HostJournal } from './schema-types.js';
import { requireAdministrativeAction } from '../../policy/admin-action.js';
import { acceptedPolicyLayers, categoryResources } from './administrative.js';
import { objectDigest, terminalOperation, commitOperation, type PreparedOperation } from './operation.js';
import { type RegistryInteraction } from './terminal.js';
import type { RegistryArgs } from './arguments.js';
import type { HostOutput } from './schema-types.js';
export async function authorizeOperation(prepared: PreparedOperation, args: RegistryArgs, interaction: RegistryInteraction = {}): Promise<HostOutput> {
  if (prepared.plan.strictActivation) { await prepared.recheck(); assertWritersReady(prepared.plan.strictActivation.inventory); }
  if (prepared.plan.operation === 'repin') {
    if (!args.flags.has('interactive') && !args.flags.has('authorize') || args.flags.has('grant')) throw new Error('FOREGROUND_TERMINAL_REQUIRED');
    await prepared.recheck();
    return terminalOperation(prepared, interaction);
  }
  if (prepared.plan.operation === 'retire' && retirementConsumers(prepared.plan, prepared.view!.registry).length === 0) {
    if (!args.flags.has('interactive')) throw new Error('FOREGROUND_TERMINAL_REQUIRED: supply --interactive');
    return terminalOperation(prepared, interaction);
  }
  if (prepared.plan.operation === 'rebind' && prepared.view?.registry.projects.find(p => p.id === prepared.project.id)?.adminPolicy === 'grant-required' && !maintenanceContext(prepared.project.workspace.path)) {
    persistOperationProposal(prepared);
    return withTrustMaintenance(prepared.project.workspace.path, objectDigest(prepared.plan), () => authorizeOperation(prepared, args, interaction));
  }
  const old = prepared.view?.registry.projects.find(p => p.id === prepared.project.id);
  if (prepared.plan.operation !== 'retire' && (!old || old.adminPolicy === 'terminal-or-grant' && prepared.plan.affectedProjects.every(a => prepared.view?.registry.projects.find(p => p.id === a.projectId)?.adminPolicy === 'terminal-or-grant') || old.acceptedRoot === null && prepared.plan.operation === 'install' && args.flags.has('first-enrollment') && args.flags.has('ack-first-enrollment-no-admin'))) {
    if (!args.flags.has('interactive') && !args.flags.has('grant') && !args.flags.has('authorize')) throw new Error('FOREGROUND_TERMINAL_REQUIRED: supply --interactive');
    if (args.flags.has('interactive')) return terminalOperation(prepared, interaction);
  }
  if (args.flags.has('interactive')) throw new Error('ADMINISTRATIVE_GRANT_REQUIRED: --interactive cannot bypass grant-required');
  if (!args.flags.has('grant') && !args.flags.has('authorize')) throw new Error('ADMINISTRATIVE_GRANT_REQUIRED');
  if (args.flags.has('authorize') && args.flags.get('authorize') !== objectDigest(prepared.plan)) throw new Error('ADMINISTRATIVE_DIGEST_MISMATCH');
  const receipts: string[] = [];
  for (const consumer of retirementConsumers(prepared.plan, prepared.view!.registry)) {
    const affected = prepared.plan.affectedProjects.find(p => p.projectId === consumer.id)!;
    if (!consumer) throw new Error('UNKNOWN_ADMINISTRATIVE_CONSUMER');
    const location = prepared.plan.operation === 'rebind' ? prepared.registry.projects.find(p => p.id === consumer.id)!.workspace.path : consumer.workspace.path;
    // The action owner enters the exact protected maintenance scope before policy resolution.
    if (!maintenancePlan(objectDigest(prepared.plan))) await acceptedPolicyLayers(consumer);
    for (const category of affected.categories) {
      const run = () => requireAdministrativeAction(location, category, objectDigest(prepared.plan), categoryResources(category, affected.resources),
        { ...(args.flags.has('grant') && prepared.plan.categories.length === 1 ? { grantId: String(args.flags.get('grant')) } : {}), digest: objectDigest(prepared.plan) });
      const checked = maintenancePlan(objectDigest(prepared.plan)) ? await withTrustMaintenance(location, objectDigest(prepared.plan), run) : await run();
      if (!checked.receipt) throw new Error('ADMINISTRATIVE_RECEIPT_REQUIRED');
      receipts.push(checked.receipt.effectId);
    }
  }
  await prepared.recheck();
  const authorization: HostJournal['authorization'] = { method: 'administrative', planDigest: objectDigest(prepared.plan), receiptEffectIds: receipts, at: new Date().toISOString() };
  const original = prepared.recheck;
  prepared.recheck = async () => {
    await original();
    await recheckOriginalReceipts({ authorization, plan: prepared.plan, operation: prepared.plan.operation } as HostJournal, prepared.view!.registry);
  };
  return commitOperation(prepared, authorization);
}
