import { assertHardwareRelease } from './hardware-release.js';
import { assertApprovalSource } from '../approval-signer.js';
import { preflightStrictCapture } from './strict-capture-preflight.js';
// Strict approval tuples and floors compose with the existing paired host transaction owner.
import { projectControlPath } from '../../config/project-artifacts.js';
import { prepareTrustInstall } from '../../security/trust-paired-installer.js';
import { publicKeyFingerprint, sha256, type ArtifactTrustRoot } from '../../security/artifact-trust.js';
import { validateNextBody, inspectionProgress } from '../../security/trust-authoring.js';
import { verifyRootTransition } from '../../security/artifact-trust.js';
import { readPublicHostContext } from '../../security/trust-host-read.mjs';
import { readJevRegistry } from './store.mjs';
import { acceptedSnapshots } from './trust-maintenance.js';
import { acceptedPolicyLayers, administrativeReadiness } from './administrative.js';
import { assertReplacementHistory, assertArchiveIntact } from './history.js';
import { sameDirectoryIdentity, directoryIdentity } from './identity.mjs';
import { optionalPublic } from './inventory.js';
import { digest } from './files.mjs';
import { newPlan, objectDigest, sealOperation, type PreparedOperation } from './operation.js';
import { absolute, required, onlyFlags, SUBSYSTEMS, type RegistryArgs } from './arguments.js';
import { strictHistory } from './strict-history.js';
import { assertStrictKeySeparation } from './strict-key-separation.js';
import { writerInventory } from './writer-inventory.js';
import { assertWritersReady } from './writer-processes.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
import { parsePublicTrustState } from './trust-state.js';
import type { HostProject, HostProvider, HostTier } from './schema-types.js';
const committing = new WeakSet<PreparedOperation>();
export const beginStrictEnrollmentCommit = (prepared: PreparedOperation): void => { committing.add(prepared); };

export async function prepareStrictEnrollment(args: RegistryArgs): Promise<PreparedOperation> {
  onlyFlags(args, ['workspace', 'principal', 'tier', 'approval-ref', 'enable-strict', 'all-writers-upgraded', 'expected-registry-digest',
    'next-root', 'expected-next-root-sha256', 'expected-root-sha256', 'expected-installed-root-sha256', 'interactive', 'grant', 'authorize']);
  if (!args.flags.has('enable-strict') || !args.flags.has('all-writers-upgraded')) throw new Error('STRICT_ACTIVATION_AND_WRITER_UPGRADE_REQUIRED');
  if (args.groups.length) throw new Error('STRICT_ENROLLMENT_HAS_NO_SUBSYSTEM_GROUP');
  const workspace = absolute(args, 'workspace'), context = readPublicHostContext(workspace, true)!;
  const view = await readJevRegistry();
  if (!view || view.digest !== context.digest || required(args, 'expected-registry-digest') !== view.digest) throw new Error('REGISTRY_CAS_CONFLICT');
  const principal = required(args, 'principal'), tier = required(args, 'tier') as HostTier;
  if (!['standard', 'administrative', 'break-glass'].includes(tier)) throw new Error('INVALID_APPROVAL_TIER');
  if (!args.delegations.length) throw new Error('Supply --delegation');
  const provider = view.registry.providers.find(provider => provider.id === required(args, 'approval-ref'));
  if (!provider) throw new Error('REGISTERED_APPROVAL_SOURCE_REQUIRED');
  if (provider.kind === 'hardware') assertHardwareRelease(provider, view.registry);
  assertApprovalSource(provider, view.registry);
  assertStrictKeySeparation(view.registry, provider, tier, acceptedSnapshots(context.project).root);
  const configure = (project: HostProject, root: ArtifactTrustRoot) => bindStrictTuple(project, root, provider, principal, tier, args.delegations);
  let prepared: PreparedOperation;
  if (args.flags.has('next-root')) {
    const installed = args.flags.get('expected-installed-root-sha256') ?? args.flags.get('expected-root-sha256');
    if (typeof installed !== 'string') throw new Error('Supply --expected-installed-root-sha256');
    prepared = await prepareTrustInstall({ workspace, operation: 'update', args: ['--workspace', workspace,
      '--next', absolute(args, 'next-root'), '--fingerprint', required(args, 'expected-next-root-sha256'),
      '--expected-installed-root-sha256', installed, '--expected-registry-digest', view.digest], configureProject: configure });
    prepared.plan.operation = 'enroll'; prepared.plan.categories = ['admin.effect-keys.write', 'admin.delegation.write'];
    prepared.plan.resources = ['host:effect-key-registry', ...prepared.plan.resources];
    prepared.plan.affectedProjects[0].categories = prepared.plan.categories; prepared.plan.affectedProjects[0].resources = prepared.plan.resources;
  } else {
    if (['expected-next-root-sha256', 'expected-root-sha256', 'expected-installed-root-sha256'].some(flag => args.flags.has(flag))) throw new Error('ROOT_TRANSITION_FLAGS_REQUIRE_NEXT_ROOT');
    const registry = structuredClone(view.registry); registry.revision++;
    const project = registry.projects.find(project => project.id === context.project.id)!;
    configure(project, acceptedSnapshots(context.project).root);
    prepared = { registry, view, project, files: [], plan: newPlan('enroll', project, view, registry, objectDigest(provider)), recheck: async () => {} };
  }
  const root = enrollmentRoot(prepared);
  for (const tuple of prepared.project.retiredApprovals.slice(context.project.retiredApprovals.length)) tuple.retiredAt = prepared.plan.createdAt;
  const history = await strictHistory(context.project, prepared.project, root, new Date().toISOString(), view.registry.providers);
  const inventory = await writerInventory(context.project, history.writers);
  prepared.plan.reapprovalRequired = history.rows;
  prepared.plan.strictActivation = { historyDigest: history.digest, inventoryDigest: inventory.digest, inventory: inventory.inventory, runtimeVersion: inventory.runtimeVersion, writers: inventory.writers,
    tuple: structuredClone(prepared.project.approvals.find(tuple => tuple.principal === principal && tuple.tier === tier)!) };
  for (const path of [...history.preimages, ...inventory.entries.map(entry => entry.path),
    projectControlPath(workspace, 'security/artifact-trust-root.json'), projectControlPath(workspace, 'security/artifact-trust-state.json')]) {
    if (prepared.plan.inputPreimages.some(input => input.path === path)) continue;
    const bytes = optionalPublic(path); prepared.plan.inputPreimages.push({ path, digest: bytes ? digest(bytes) : null });
  }
  prepared.recheck = () => recheckStrictEnrollment(prepared);
  const beforeCommit = prepared.beforeCommit;
  prepared.beforeCommit = async () => { beginStrictEnrollmentCommit(prepared); await recheckStrictEnrollment(prepared); await beforeCommit?.(); };
  sealOperation(prepared); await prepared.recheck(); return prepared;
}
function bindStrictTuple(project: HostProject, root: ArtifactTrustRoot, provider: HostProvider, principal: string, tier: HostTier, delegationIds: string[], at = new Date().toISOString()): void {
  const identity = root.signed.identities.find(identity => identity.id === principal);
  if (!identity || identity.kind !== 'public-key' || identity.algorithm !== 'ed25519'
    || publicKeyFingerprint(identity.publicKey) !== publicKeyFingerprint(provider.publicSpkiDer)) throw new Error('APPROVAL_PRINCIPAL_KEY_MISMATCH');
  const allowed = new Set(root.signed.delegations.filter(delegation => delegation.keyIds.includes(principal) && delegation.authorizationScope?.tiers.includes(tier)).map(delegation => delegation.id));
  if (delegationIds.some(id => !allowed.has(id))) throw new Error('APPROVAL_DELEGATION_MISMATCH');
  const fingerprint = publicKeyFingerprint(provider.publicSpkiDer);
  if (project.approvals.concat(project.retiredApprovals).some(tuple => tuple.mode === 'independent' && (tuple.tier === 'break-glass') !== (tier === 'break-glass')
    && publicKeyFingerprint(tuple.publicSpkiDer) === fingerprint) || tier === 'break-glass' && root.signed.identities.some(identity => root.signed.root.keyIds.includes(identity.id)
    && identity.kind === 'public-key' && publicKeyFingerprint(identity.publicKey) === fingerprint)) throw new Error('DISTINCT_BREAK_GLASS_KEY_REQUIRED');
  const previous = project.approvals.find(tuple => tuple.principal === principal && tuple.tier === tier);
  if (previous && publicKeyFingerprint(previous.publicSpkiDer) !== publicKeyFingerprint(provider.publicSpkiDer)) throw new Error('APPROVAL_IDENTITY_REBIND_REFUSED');
  const retiring = project.approvals.filter(tuple => tuple.mode === 'legacy-bound' || tuple === previous);
  project.retiredApprovals.push(...retiring.map(tuple => ({ ...tuple, retiredAt: at })));
  project.approvals = project.approvals.filter(tuple => !retiring.includes(tuple));
  project.approvals.push({ principal, tier, providerRef: provider.id, publicSpkiDer: provider.publicSpkiDer, delegationIds: [...delegationIds].sort(), mode: 'independent' });
  project.approvalPolicy = 'strict-independent';
  project.formatFloors = SUBSYSTEMS.map(subsystem => ({ subsystem, minimumGrantVersion: 3, minimumBundleVersion: 2, v3RecordVersion: 2 }));
}
function enrollmentRoot(prepared: PreparedOperation): ArtifactTrustRoot {
  const rootPath = projectControlPath(prepared.project.workspace.path, 'security/artifact-trust-root.json');
  const bytes = prepared.files.find(file => file.path === rootPath)?.after;
  return bytes ? bootstrapCurrentTrustRoot(bytes, prepared.project.acceptedRoot!.rootSha256, 'candidate').root : acceptedSnapshots(prepared.view!.registry.projects.find(p => p.id === prepared.project.id)!).root;
}
export async function recheckStrictEnrollment(prepared: PreparedOperation, requireOperationUses = committing.has(prepared)): Promise<void> {
  const { plan, registry, project } = prepared, old = prepared.view!.registry.projects.find(p => p.id === project.id)!;
  if (!old || !plan.strictActivation || plan.operation !== 'enroll' || project.approvalPolicy !== 'strict-independent') throw new Error('STRICT_ENROLLMENT_PLAN_REQUIRED');
  if (!sameDirectoryIdentity(old.workspace, directoryIdentity(old.workspace.path)) || !sameDirectoryIdentity(old.artifactRoot, directoryIdentity(old.artifactRoot.path))
    || old.gitDir && !sameDirectoryIdentity(old.gitDir, directoryIdentity(old.gitDir.path))) throw new Error('HOST_PROJECT_IDENTITY_CHANGED');
  assertArchiveIntact(old);
  const root = enrollmentRoot(prepared), prior = acceptedSnapshots(old);
  for (const [name, accepted] of [['artifact-trust-root.json', prior.rootBytes], ['artifact-trust-state.json', prior.stateBytes]] as const) {
    const path = projectControlPath(old.workspace.path, `security/${name}`), live = optionalPublic(path), publication = prepared.files.find(file => file.path === path);
    if (!live) throw new Error('STRICT_ACCEPTED_LIVE_PAIR_MISMATCH');
    if (publication) {
      if (!publication.before?.equals(accepted) || !live.equals(accepted) && !live.equals(publication.after ?? Buffer.alloc(0))) throw new Error('STRICT_ACCEPTED_LIVE_PAIR_MISMATCH');
    } else if (!live.equals(accepted)) throw new Error('STRICT_ACCEPTED_LIVE_PAIR_MISMATCH');
  }
  const candidateBytes = prepared.files.find(file => file.path === projectControlPath(project.workspace.path, 'security/artifact-trust-root.json'))?.after ?? prior.rootBytes;
  if (root.signed.version !== project.acceptedRoot?.version || sha256(candidateBytes) !== project.acceptedRoot?.rootSha256) throw new Error('STRICT_ROOT_MISMATCH');
  if (old.acceptedRoot?.rootSha256 !== project.acceptedRoot?.rootSha256) {
    const bytes = prepared.files.find(file => file.path === projectControlPath(project.workspace.path, 'security/artifact-trust-root.json'))?.after;
    if (!bytes) throw new Error('STRICT_ROOT_TRANSITION_REQUIRED');
    validateNextBody(prior.root, root.signed); verifyRootTransition(prior.rootBytes, bytes, prior.state);
    if (inspectionProgress(root, prior.root).missingPossession.length) throw new Error('ROOT_MEMBER_POSSESSION_REQUIRED');
    const stateBytes = prepared.files.find(file => file.path === projectControlPath(project.workspace.path, 'security/artifact-trust-state.json'))?.after;
    if (!stateBytes || digest(stateBytes) !== project.acceptedStateDigest) throw new Error('STRICT_ROOT_STATE_REQUIRED');
    const state = parsePublicTrustState(stateBytes);
    if (state.rootVersion !== project.acceptedRoot.version || state.rootSha256 !== project.acceptedRoot.rootSha256
      || objectDigest(state.channels) !== objectDigest(prior.state.channels) || Date.parse(state.trustedTime) < Date.parse(prior.state.trustedTime)
      || Date.parse(state.trustedTime) > Date.now()) throw new Error('STRICT_ROOT_STATE_MISMATCH');
  }
  assertReplacementHistory(project, root);
  const expected = structuredClone(prepared.view!.registry); expected.revision++;
  const expectedProject = expected.projects.find(p => p.id === project.id)!;
  const tuple = plan.strictActivation.tuple;
  const selectedProvider = registry.providers.find(provider => provider.id === tuple.providerRef);
  if (!selectedProvider) throw new Error('REGISTERED_APPROVAL_SOURCE_REQUIRED');
  assertApprovalSource(selectedProvider, registry);
  bindStrictTuple(expectedProject, root, selectedProvider, tuple.principal, tuple.tier, tuple.delegationIds, plan.createdAt);
  if (objectDigest(expectedProject.approvals.find(value => value.principal === tuple.principal && value.tier === tuple.tier)) !== objectDigest(tuple)) throw new Error('STRICT_ENROLLMENT_TUPLE_CHANGED');
  expectedProject.acceptedRoot = project.acceptedRoot; expectedProject.acceptedStateDigest = project.acceptedStateDigest;
  if (objectDigest(expected) !== objectDigest(registry)) throw new Error('MIXED_STRICT_ENROLLMENT_REFUSED');
  for (const tuple of project.approvals.filter(tuple => tuple.mode === 'independent')) {
    const provider = registry.providers.find(provider => provider.id === tuple.providerRef);
    if (!provider || provider.publicSpkiDer !== tuple.publicSpkiDer) throw new Error('REGISTERED_APPROVAL_SOURCE_REQUIRED');
    assertApprovalSource(provider, registry);
    assertStrictKeySeparation(registry, provider, tuple.tier, root);
    const candidate = structuredClone(project); candidate.approvals = []; candidate.retiredApprovals = [];
    bindStrictTuple(candidate, root, provider, tuple.principal, tuple.tier, tuple.delegationIds);
  }
  if (project.formatFloors.length !== SUBSYSTEMS.length || project.formatFloors.some(floor => floor.minimumGrantVersion !== 3 || floor.minimumBundleVersion !== 2 || floor.v3RecordVersion !== 2)) throw new Error('STRICT_FORMAT_FLOORS_REQUIRED');
  await preflightStrictCapture(project, registry, root);
  const history = await strictHistory(old, project, root, new Date().toISOString(), prepared.view!.registry.providers, plan, requireOperationUses), inventory = await writerInventory(old, history.writers);
  if (history.digest !== plan.strictActivation.historyDigest || objectDigest(history.rows) !== objectDigest(plan.reapprovalRequired)) throw new Error('STRICT_REAPPROVAL_SNAPSHOT_CHANGED');
  if (inventory.digest !== plan.strictActivation.inventoryDigest || inventory.runtimeVersion !== plan.strictActivation.runtimeVersion
    || objectDigest(inventory.writers) !== objectDigest(plan.strictActivation.writers)
    || objectDigest(inventory.inventory) !== objectDigest(plan.strictActivation.inventory)) throw new Error('STRICT_WRITER_INVENTORY_CHANGED');
  if (committing.has(prepared)) assertWritersReady(inventory.inventory);
  for (const input of plan.inputPreimages) {
    const bytes = optionalPublic(input.path), actual = bytes ? digest(bytes) : null;
    const publication = prepared.files.find(file => file.path === input.path);
    if (actual !== input.digest && (!publication || actual !== (publication.after ? digest(publication.after) : null))) throw new Error('STRICT_ENROLLMENT_INPUT_CHANGED');
  }
  if ((await administrativeReadiness(old.workspace.path, root, project, registry, await acceptedPolicyLayers(old))).some(path => !path.usable)) throw new Error('ADMINISTRATIVE_PATH_UNUSABLE');
}
