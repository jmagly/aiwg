import { isPolicyRecapture, policyRecaptureDiff } from './policy-recapture.js';
import { retirementConsumers } from './retirement-authority.js';
import { rebindConfigLocks } from './rebind-locks.js';
import { recheckOperationIdentity } from './operation-identity.js';
// One registry-last transaction owner for lifecycle, paired trust and shared policy publication.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { accountPaths, digest, atomicPublish, checkedAncestors } from './files.mjs';
import { canonicalBytes } from './json.mjs';
import { signingPreflight } from './environment.mjs';
import { readJevRegistry } from './store.mjs';
import { writeRegistryTransaction, type TransactionOwners } from './transaction.mjs';
import { validateRegistry, validateShape } from './schema.mjs';
import { initializeSecurityDirectory } from './initialize.mjs';
import { preimage } from './transaction-files.mjs';
import { acquireDirectoryLock } from '../../artifacts/prebuilt-build-lock.js';
import { hitlDigest } from '../../policy/hitl.js';
import { getConfigPath } from '../../config/control-config-path.js';
import { optionalPublic } from './inventory.js';
import { hostResult } from '../../security/trust-authoring-report.js';
import { persistOperationProposal } from './proposal.js';
import { adoptionApprovalMessage } from './adoption-next.js';
import { terminalConfirm, type RegistryInteraction } from './terminal.js';
import type { HostRegistry, HostPlan, HostJournal, HostProject, HostOutput } from './schema-types.js';
export type RegistryView = Awaited<ReturnType<typeof readJevRegistry>>;
export interface MutationFile { path: string; before: Buffer | null; after: Buffer | null }
export interface PreparedOperation {
  registry: HostRegistry;
  plan: HostPlan;
  files: MutationFile[];
  view: RegistryView;
  project: HostProject;
  recheck: () => Promise<void>;
  recheckLocked?: () => void;
  detachedPublication?: TransactionOwners['detachedPublication'];
  beforeCommit?: () => Promise<void>;
}
export const objectDigest = (value: unknown) => hitlDigest(value);
export const emptyRegistry = (): HostRegistry => ({ schemaVersion: 'aiwg.host-key-registry.v1', revision: 0, tools: [], credentialInputs: [], providers: [], projects: [], jevRefusals: [], tombstones: [] });
export function newPlan(operation: HostPlan['operation'], project: HostProject, view: RegistryView, registry: HostRegistry, _configDigest: string): HostPlan {
  const configPath = getConfigPath(project.workspace.path), configBytes = optionalPublic(configPath);
  const old = view?.registry.projects.find(entry => entry.id === project.id);
  return { operation, projectId: project.id, configDigest: digest(configBytes ?? Buffer.alloc(0)), registryBefore: view?.digest ?? null, registryAfter: digest(canonicalBytes(registry)),
    acceptedBefore: old?.acceptedRoot ?? null, acceptedAfter: project.acceptedRoot, categories: ['admin.effect-keys.write'], resources: ['host:effect-key-registry'],
    publications: [], inputPreimages: [{ path: configPath, digest: configBytes ? digest(configBytes) : null }], policyPreimages: old?.ceilingPreimages ?? [], reapprovalRequired: [], attemptId: randomUUID(), createdAt: new Date().toISOString(),
    affectedProjects: [{ projectId: project.id, beforeRecordDigest: old ? objectDigest(old) : null, afterRecordDigest: objectDigest(project), categories: ['admin.effect-keys.write'], resources: ['host:effect-key-registry'] }], renewal: null, retirement: null };
}
export function operationOutput(prepared: PreparedOperation, dryRun: boolean): HostOutput {
  const { project, plan } = prepared;
  const result = hostResult(plan.operation === 'restore' ? 'update' : plan.operation, dryRun ? 'PLAN_PREPARED' : 'HOST_TRANSACTION_COMPLETED');
  Object.assign(result, { projectId: project.id, acceptedRoot: project.acceptedRoot, approvalPolicy: project.approvalPolicy, adminPolicy: project.adminPolicy,
    rootSha256: project.acceptedRoot?.rootSha256 ?? null, rootVersion: project.acceptedRoot?.version ?? null, planDigest: objectDigest(plan), attemptId: plan.attemptId,
    reapprovalRequired: plan.reapprovalRequired, earlierApprovalsPreserved: !plan.reapprovalRequired.length, localAuthority: !dryRun && !['retire', 'unenroll'].includes(plan.operation) && !!project.acceptedRoot,
    status: dryRun ? 'draft' : plan.operation === 'adopt' ? 'adopted' : 'installed' });
  if (plan.retirementAuthorization) result.retirementAuthorization = plan.retirementAuthorization;
  if (plan.transitQualification) result.reasonDetail = `Transit ${plan.transitQualification.action} for ${plan.transitQualification.providerId}; bound projects/subsystems: ${plan.transitQualification.bindings.map(b => `${b.projectId}/${b.subsystem}`).join(', ') || 'none'}.`;
  if (plan.operation === 'adopt' && project.acceptedRoot) result.reasonDetail = adoptionApprovalMessage(plan.reapprovalRequired);
  if (plan.strictActivation) result.reasonDetail = 'Strict independent approvals are enabled by this one-way transaction. Listed approvals require native approval again. Legacy positive approvals cannot be restored by removing a provider or lowering a format version.';
  if (plan.repin) result.reasonDetail = `Review all ${plan.repin.changedDelegations.length} delegation changes in the repin plan; earlier approvals remain bound by delegation ID.`;
  if (plan.repin?.requiredAcknowledgement) result.reasonDetail += `\nReview all ${plan.repin.droppedRevocations.length} dropped or changed revocations in the repin plan, including identity, scope, window and reason; rerun repin with --ack-dropped-revocations ${plan.repin.requiredAcknowledgement}.`;
  if (dryRun) {
    result.proposal = persistOperationProposal(prepared);
    if (result.proposal) result.remediationArgv = ['aiwg', ...(['install', 'update', 'repair-state', 'repin'].includes(plan.operation)
      ? ['verify', 'trust', plan.operation === 'install' ? 'bootstrap' : plan.operation === 'repin' ? 'repin' : 'update'] : ['effect', 'keys', plan.operation]), '--workspace', project.workspace.path, '--authorize', objectDigest(plan)];
  }
  if (dryRun && result.proposal && plan.operation === 'policy-write') result.remediationArgv = ['aiwg', 'config', 'set', '--key', 'authorization.hitl', '--authorize', objectDigest(plan)];
  if (dryRun && result.proposal && plan.operation === 'policy-renew') result.remediationArgv = ['aiwg', 'config', 'set', '--key', 'authorization.hitl', '--renew-policy-review', '--authorize', objectDigest(plan)];
  if (prepared.view && isPolicyRecapture({ plan, before: prepared.view.registry, after: prepared.registry, files: prepared.files })) {
    result.reasonDetail = policyRecaptureDiff({ plan, before: prepared.view.registry, after: prepared.registry, files: prepared.files });
    if (dryRun) result.remediationArgv = ['aiwg', 'effect', 'keys', 'policy', 'recapture', '--workspace', project.workspace.path, '--authorize', objectDigest(plan)];
  }
  if (dryRun) result.review = { plan, project: { ...project, routine: Object.fromEntries(Object.entries(project.routine).map(([key, binding]) => [key, { providerRef: binding!.providerRef }])) }, providers: prepared.registry.providers.filter(provider => provider.publicSpkiDer && (Object.values(project.routine).some(binding => binding?.providerRef === provider.id) || project.approvals.some(tuple => tuple.providerRef === provider.id))).map(({ id, kind, publicSpkiDer, interaction }) => ({ id, kind, publicSpkiDer, interaction })),
    pendingProviders: Object.values(project.routine).flatMap(binding => binding?.legacySelector && !prepared.registry.providers.find(provider => provider.id === binding.providerRef)?.publicSpkiDer ? [{ id: binding.providerRef, kind: binding.legacySelector.kind }] : []) };
  return result;
}
export async function recheckPreimages(prepared: PreparedOperation): Promise<void> {
  for (const file of prepared.files) {
    const live = preimage(file.path, accountPaths().account.uid);
    if ((live === null) !== (file.before === null) || live && !live.equals(file.before!)) throw new Error(`HOST_TRANSACTION_PREIMAGE_CONFLICT: ${file.path}`);
  }
}
export async function projectLocks<T>(projects: HostProject[], callback: () => Promise<T>): Promise<T> {
  const releases: Array<() => Promise<void>> = [];
  try {
    for (const project of [...projects].sort((a, b) => a.id.localeCompare(b.id))) {
      const parent = join(project.workspace.path, '.aiwg/security');
      // Missing-workspace retirement intentionally holds only the host lock.
      let recheck: () => void;
      try { recheck = checkedAncestors(parent, accountPaths().account.uid); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      // Pin acquisition, stale-owner handling and release to the same directory
      // even if a workspace component is renamed while waiting for the lock.
      const fd = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      releases.push(async () => closeSync(fd));
      const opened = fstatSync(fd), named = requireDirectory(parent);
      recheck();
      if (opened.dev !== named.dev || opened.ino !== named.ino) throw new Error('HOST_CONTROL_DIRECTORY_CHANGED');
      const lock = join('/proc/self/fd', String(fd), '.host-trust.lock');
      for (const path of [lock, lock + '.recovery']) {
        try { requireDirectory(path); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      releases.push(await acquireDirectoryLock(lock, { timeoutMs: 5000, reclaimDeadOwner: true }));
      recheck();
    }
    return await callback();
  } finally { for (const release of releases.reverse()) await release(); }
}
function requireDirectory(path: string) { const stat = lstatSync(path); if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o022) throw new Error('HOST_CONTROL_DIRECTORY_UNSAFE'); return stat; }
export function sealOperation(prepared: PreparedOperation): void {
  prepared.plan.publications = prepared.files.map(file => ({ path: file.path, beforeDigest: file.before === null ? null : digest(file.before), afterDigest: file.after === null ? null : digest(file.after) }));
  prepared.plan.registryAfter = digest(canonicalBytes(prepared.registry));
  const record = prepared.registry.projects.find(project => project.id === prepared.project.id) ?? prepared.registry.tombstones.find(t => t.kind === 'project' && t.id === prepared.project.id);
  prepared.plan.affectedProjects.find(p => p.projectId === prepared.project.id)!.afterRecordDigest = objectDigest(record);
}
export async function commitOperation(prepared: PreparedOperation, authorization: HostJournal['authorization']): Promise<HostOutput> {
  signingPreflight();
  if (authorization.method === 'detached-human' && (prepared.plan.operation !== 'adopt' || !prepared.recheckLocked || !prepared.detachedPublication)) throw new Error('DETACHED_APPROVAL_REQUIRED');
  recheckOperationIdentity(prepared);
  await prepared.recheck();
  await prepared.beforeCommit?.();
  const paths = accountPaths();
  const { plan, registry, files } = prepared;
  const id = `tx-${plan.attemptId}`;
  const attempt = join(paths.security, 'transactions', id);
  const journal: HostJournal = { schemaVersion: 'aiwg.host-key-transaction.v1', id, projectId: plan.projectId, operation: plan.operation, phase: 'prepared',
    registryBefore: plan.registryBefore, registryAfter: plan.registryAfter, revisionBefore: prepared.view?.registry.revision ?? 0, revisionAfter: registry.revision,
    acceptedBefore: plan.acceptedBefore, acceptedAfter: plan.acceptedAfter, plan, authorization, createdAt: plan.createdAt,
    files: files.map((file, index) => ({ path: file.path, beforeDigest: file.before === null ? null : digest(file.before), afterDigest: file.after === null ? null : digest(file.after),
      beforeCopy: file.before === null ? null : join(attempt, `${index}-before`), afterCopy: file.after === null ? null : join(attempt, `${index}-after`) } as HostJournal['files'][number])) };
  validateRegistry(registry); validateShape('journal', journal);
  if (canonicalBytes(registry).length > 1024 * 1024 || canonicalBytes(journal).length > 1024 * 1024
    || files.some(file => [file.before, file.after].some(bytes => bytes && bytes.length > 32 * 1024 * 1024))) throw new Error('REGISTRY_SIZE_LIMIT');
  initializeSecurityDirectory();
  await writeRegistryTransaction({ registry, journal, detachedPublication: prepared.detachedPublication, withProjectLocks: callback => {
      for (const file of files) {
        const parents: string[] = []; let parent = dirname(file.path);
        while (true) {
          try { requireDirectory(parent); break; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          parents.unshift(parent); parent = dirname(parent);
        }
        checkedAncestors(parent, paths.account.uid);
        for (const directory of parents) { mkdirSync(directory, { mode: 0o700 }); checkedAncestors(directory, paths.account.uid); }
      }
      return projectLocks(registry.projects.filter(p => plan.affectedProjects.some(a => a.projectId === p.id)), () => rebindConfigLocks(plan, registry, callback)); },
    recheck: async () => { recheckOperationIdentity(prepared); await prepared.recheck(); await recheckPreimages(prepared); prepared.recheckLocked?.(); }, snapshotFiles: async () => {
      for (let index = 0; index < files.length; index++) for (const side of ['before', 'after'] as const) {
        const bytes = files[index][side]; if (bytes !== null) atomicPublish(join(attempt, `${index}-${side}`), bytes, paths.account.uid);
      }
    } });
  return operationOutput(prepared, false);
}
export async function terminalOperation(prepared: PreparedOperation, interaction: RegistryInteraction = {}): Promise<HostOutput> {
  const terminalRetirement = prepared.plan.operation === 'retire' && retirementConsumers(prepared.plan, prepared.view!.registry).length === 0;
  if (prepared.plan.operation === 'retire' && !terminalRetirement) throw new Error('ADMINISTRATIVE_GRANT_REQUIRED: sibling authority survives');
  if (!terminalRetirement && prepared.view?.registry.projects.some(p => prepared.plan.affectedProjects.some(a => a.projectId === p.id) && p.adminPolicy === 'grant-required' && !(prepared.plan.operation === 'install' && p.acceptedRoot === null))) throw new Error('ADMINISTRATIVE_GRANT_REQUIRED: terminal consent cannot bypass the captured ceiling');
  const display = JSON.stringify({ review: operationOutput(prepared, false).reasonDetail, plan: prepared.plan, project: prepared.project, providers: prepared.registry.providers,
    message: prepared.plan.strictActivation ? 'Strict independent approvals are enabled by this one-way transaction; every listed approval requires native approval again.' : prepared.plan.reapprovalRequired.length ? 'Listed changes require explicit reapproval; strict approvals remain off.' : 'Earlier approvals stay valid; strict approvals remain off.', independentCheck: false }, null, 2);
  await terminalConfirm(display, objectDigest(prepared.plan), interaction);
  return commitOperation(prepared, { method: 'terminal', planDigest: objectDigest(prepared.plan), receiptEffectIds: [], at: new Date().toISOString() });
}
