import { rebindConfigLocks } from './rebind-locks.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
// Foreground recovery uses the frozen journal without credentials. Detached adoption
// requires an exact claim. Only a forward retry needs live approval and keys.
import { join } from 'node:path';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { parseProtectedJson } from './json.mjs';
import { validateShape, validateRegistry } from './schema.mjs';
import { resumeRegistryTransaction } from './transaction.mjs';
import { assertSigningBoundary, signingPreflight } from './environment.mjs';
import { projectLocks, objectDigest } from './operation.js';
import type { AdoptionInteraction } from './adopt.js';
import { checkDetachedRecovery, detachedPublication, type AdoptionProof } from './detached-adoption.js';
import { terminalConfirm } from './terminal.js';
import { recheckOriginalReceipts } from './recovery-authority.js';
import { recheckRecoveryCandidates } from './recovery-validation.js';
import { hostResult } from '../../security/trust-authoring-report.js';
import type { HostJournal, HostRegistry, HostOutput } from './schema-types.js';
import { required, onlyFlags, type RegistryArgs } from './arguments.js';
export async function resumeHostOperation(args: RegistryArgs, interaction: AdoptionInteraction = {}, proof?: AdoptionProof): Promise<HostOutput> {
  if (!proof) onlyFlags(args, ['workspace', 'retry', 'transaction-id', 'restore-previous', 'interactive']);
  signingPreflight(); assertSigningBoundary();
  if (!args.flags.has('retry') || !proof && !args.flags.has('interactive')) throw new Error('EXPLICIT_FOREGROUND_RECOVERY_REQUIRED');
  const id = proof ? 'tx-' + proof.plan.nonce : required(args, 'transaction-id'); if (!/^[a-z][a-z0-9-]{0,62}$/.test(id)) throw new Error('INVALID_TRANSACTION_ID');
  const paths = accountPaths(), directory = join(paths.security, 'transactions', id);
  const journal = validateShape<HostJournal>('journal', parseProtectedJson(checkedFile(join(directory, 'transaction.json'), paths.account.uid)));
  if (journal.id !== id) throw new Error('HOST_TRANSACTION_ID_MISMATCH');
  const loadRegistry = (side: 'before' | 'after'): HostRegistry | null => {
    const expected = side === 'before' ? journal.registryBefore : journal.registryAfter;
    if (!expected) return null;
    const bytes = checkedFile(join(directory, `registry-${side}.json`), paths.account.uid);
    if (digest(bytes) !== expected) throw new Error('HOST_TRANSACTION_SNAPSHOT_INVALID');
    return validateRegistry(parseProtectedJson(bytes));
  };
  const before = loadRegistry('before'), after = loadRegistry('after')!;
  const restore = args.flags.has('restore-previous');
  if (proof && (restore || journal.authorization.method !== 'detached-human' || journal.operation !== 'adopt')) throw new Error('DETACHED_RECOVERY_MISMATCH');
  if (!proof) await terminalConfirm(JSON.stringify({ plan: journal.plan, restorePrevious: restore, consumedReceipts: journal.authorization.receiptEffectIds }, null, 2), journal.authorization.planDigest, interaction);
  const project = after.projects.find(project => project.id === journal.projectId);
  if (proof && !project) throw new Error('DETACHED_RECOVERY_MISMATCH');
  const outcome = await resumeRegistryTransaction({ id, restoreBeforeCommit: restore,
    detachedPublication: proof ? detachedPublication(proof, project!, after, interaction.approvalAnchor) : undefined,
    withProjectLocks: callback => projectLocks(proof ? [project!] : after.projects, () => rebindConfigLocks(journal.plan, after, callback, true)),
    recheck: async (_, committed = false) => {
      if (objectDigest(parseProtectedJson(checkedFile(join(directory, 'transaction.json'), paths.account.uid))) !== objectDigest(journal)) throw new Error('HOST_TRANSACTION_FROZEN_MISMATCH');
      if (restore) return;
      // Committed recovery verifies exact bytes; expired authority remains expired after pending is cleared.
      if (!committed && journal.authorization.method === 'detached-human' && !proof) throw new Error('DETACHED_APPROVAL_REQUIRED_FOR_RETRY');
      if (!committed && before) await recheckOriginalReceipts(journal, before);
      if (!committed) await recheckRecoveryCandidates(journal, before, after);
      if (project?.acceptedRoot) {
        const rootPath = join(paths.security, 'roots', `${project.acceptedRoot.rootSha256}.json`);
        const staged = journal.files.find(file => file.path === rootPath);
        const root = checkedFile(staged?.afterCopy ?? rootPath, paths.account.uid, 32 * 1024 * 1024);
        bootstrapCurrentTrustRoot(root, project.acceptedRoot.rootSha256, committed || before?.projects.find(p => p.id === project.id)?.acceptedRoot?.rootSha256 === project.acceptedRoot.rootSha256 ? 'accepted' : 'candidate', committed ? journal.authorization.at : new Date().toISOString());
      }
      if (proof) checkDetachedRecovery(proof, journal, after, committed, interaction.approvalAnchor);
    },
  });
  const result = hostResult(journal.operation === 'restore' ? 'update' : journal.operation, outcome.committed ? 'HOST_TRANSACTION_COMPLETED' : 'HOST_TRANSACTION_RESTORED');
  result.status = 'installed'; result.projectId = journal.projectId; result.planDigest = journal.authorization.planDigest; result.attemptId = journal.plan.attemptId;
  if (journal.plan.retirementAuthorization) result.retirementAuthorization = journal.plan.retirementAuthorization;
  result.acceptedRoot = outcome.committed ? journal.acceptedAfter : journal.acceptedBefore;
  return result;
}
