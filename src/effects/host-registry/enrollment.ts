import { assertApprovalSource } from '../approval-signer.js';
// Ordinary subsystem enrollment narrows an existing registered source without replacing a ledger genesis or approval tuple.
import { dirname } from 'node:path';
import { effectSession, type Session } from '../host.js';
import { LedgerSigningKey, parseLedgerPrivateKey, type LedgerSigner } from '../keys.js';
import { isExportedSource } from '../key-sources.js';
import { registeredKeySource } from '../registered-key-sources.js';
import { registeredTransitProvider } from '../registered-transit.js';
import { registeredTransitCa } from './transit-qualification.js';
import { assertSourceQualification } from './source-qualification.js';
import { maintenanceContext } from './trust-maintenance.js';
import { loadRegisteredNativeKey } from '../registered-native.js';
import { prepareStrictEnrollment, recheckStrictEnrollment, beginStrictEnrollmentCommit } from './strict-enrollment.js';
import { readPublicHostContext } from '../../security/trust-host-read.mjs';
import { projectControlPath } from '../../config/project-artifacts.js';
import { matchedProjectTrust } from './live-trust.js';
import { legacySelector, optionalPublic, publicRing } from './inventory.js';
import { accountPaths, checkedAncestors, checkedFile, digest } from './files.mjs';
import { readJevRegistry } from './store.mjs';
import { directoryIdentity, sameDirectoryIdentity } from './identity.mjs';
import { assertArchiveIntact } from './history.js';
import { administrativeReadiness, acceptedPolicyLayers } from './administrative.js';
import { newPlan, objectDigest, sealOperation, type PreparedOperation } from './operation.js';
import type { HostProvider, HostRegistry } from './schema-types.js';
import { absolute, onlyFlags, required, shellCommand, type RegistryArgs } from './arguments.js';
export async function prepareEnrollment(args: RegistryArgs): Promise<PreparedOperation> {
  if (args.flags.has('enable-strict')) {
    const prepared = await prepareStrictEnrollment(args);
    prepared.beforeCommit = () => verifyEnrollmentSource(prepared);
    return prepared;
  }
  onlyFlags(args, ['workspace', 'tenant', 'project', 'routine-ref', 'principal', 'tier', 'approval-ref', 'enable-strict', 'all-writers-upgraded', 'expected-registry-digest', 'interactive', 'grant', 'authorize']);
  if (args.flags.has('approval-ref') || args.flags.has('enable-strict')) {
    if (!args.flags.has('enable-strict') || !args.flags.has('all-writers-upgraded')) throw new Error('STRICT_ACTIVATION_AND_WRITER_UPGRADE_REQUIRED');
  }
  if (args.flags.has('principal') || args.flags.has('tier') || args.delegations.length) throw new Error('APPROVAL_ENROLLMENT_REQUIRES_STRICT_ACTIVATION');
  if (args.groups.length !== 1 || args.groups[0].flags.size) throw new Error('Supply one --subsystem and one --routine-ref');
  const workspace = absolute(args, 'workspace'), context = readPublicHostContext(workspace, true)!;
  if (context.project.approvalPolicy === 'strict-independent') throw new Error('STRICT_REENROLLMENT_REQUIRES_ENABLE_STRICT');
  const view = await readJevRegistry();
  if (!view || view.digest !== context.digest || view.digest !== required(args, 'expected-registry-digest')) throw new Error('REGISTRY_CAS_CONFLICT');
  if (args.flags.has('tenant') && required(args, 'tenant') !== context.project.tenant || args.flags.has('project') && required(args, 'project') !== context.project.project) throw new Error('HOST_PROJECT_SCOPE_CHANGED');
  const registry = structuredClone(view.registry); registry.revision++;
  const project = registry.projects.find(project => project.id === context.project.id)!;
  const subsystem = args.groups[0].subsystem, provider = registry.providers.find(provider => provider.id === required(args, 'routine-ref'));
  if (!provider) throw new Error('REGISTERED_ROUTINE_SOURCE_REQUIRED');
  if (provider.kind === 'hardware') throw new Error('HARDWARE_APPROVAL_LANE_REQUIRED');
  if (isExportedSource(provider)) assertSourceQualification(provider, registry);
  else if (!['file', 'keychain', 'transit'].includes(provider.kind)) throw new Error('ROUTINE_SOURCE_UNSUPPORTED');
  const session = await effectSession(workspace, subsystem);
  const ring = publicRing(session);
  if (ring && ring.key.publicKey !== provider.publicSpkiDer) throw new Error('ROTATION_REQUIRED: a registered source cannot replace an existing genesis');
  const rebindCommand = shellCommand(['aiwg', 'effect', 'keys', 'rebind', '--workspace', workspace, '--project-id', project.id, '--expected-record-digest', objectDigest(context.project), '--expected-registry-digest', view.digest, '--subsystem', subsystem, '--routine-ref', provider.id, '--dry-run']);
  const config = session.config.keyProvider;
  if (config?.type === 'registered' && config.ref !== provider.id) throw new Error('HOST_SELECTOR_REBIND_REQUIRED: ' + rebindCommand);
  const selector = config && config.type !== 'registered' ? legacySelector(session) : null;
  if (selector && (selector.kind !== provider.kind || selector.kind === 'file' && provider.kind === 'file' && selector.path !== provider.path
    || selector.kind === 'keychain' && provider.kind === 'keychain' && (selector.service !== provider.service || selector.account !== provider.account))) throw new Error('HOST_SELECTOR_REBIND_REQUIRED: ' + rebindCommand);
  project.routine[subsystem] = { providerRef: provider.id, ...(selector ? { legacySelector: selector } : {}) };
  project.dormantSubsystems = project.dormantSubsystems.filter(value => value !== subsystem);
  if (!project.formatFloors.some(floor => floor.subsystem === subsystem)) project.formatFloors.push({ subsystem, minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 });
  const plan = newPlan('enroll', project, view, registry, objectDigest(provider));
  const rootPath = projectControlPath(workspace, 'security/artifact-trust-root.json'), statePath = projectControlPath(workspace, 'security/artifact-trust-state.json');
  for (const path of [rootPath, statePath]) { const bytes = optionalPublic(path); plan.inputPreimages.push({ path, digest: bytes ? digest(bytes) : null }); }
  const prepared: PreparedOperation = { registry, view, plan, project, files: [], recheck: async () => recheckEnrollment(prepared), beforeCommit: async () => verifyEnrollmentSource(prepared) };
  sealOperation(prepared); await prepared.recheck(); return prepared;
}
export async function recheckEnrollment(prepared: PreparedOperation): Promise<void> {
  if (prepared.plan.strictActivation) return recheckStrictEnrollment(prepared);
  const old = prepared.view?.registry.projects.find(project => project.id === prepared.project.id);
  if (!old) throw new Error('HOST_PROJECT_NOT_ENROLLED');
  const expected = structuredClone(prepared.view!.registry); expected.revision++;
  const next = expected.projects.find(project => project.id === old.id)!;
  next.routine = prepared.project.routine; next.dormantSubsystems = prepared.project.dormantSubsystems; next.formatFloors = prepared.project.formatFloors;
  if (objectDigest(expected) !== objectDigest(prepared.registry)) throw new Error('MIXED_ROUTINE_ENROLLMENT_REFUSED');
  if (!sameDirectoryIdentity(old.workspace, directoryIdentity(old.workspace.path)) || !sameDirectoryIdentity(old.artifactRoot, directoryIdentity(old.artifactRoot.path)) || old.gitDir && !sameDirectoryIdentity(old.gitDir, directoryIdentity(old.gitDir.path))) throw new Error('HOST_PROJECT_IDENTITY_CHANGED');
  for (const [subsystem, binding] of Object.entries(prepared.project.routine)) {
    if (objectDigest(binding) === objectDigest(old.routine[subsystem as keyof typeof old.routine] ?? null)) continue;
    const provider = prepared.registry.providers.find(p => p.id === binding!.providerRef)!;
    if (provider.kind === 'transit') {
      if (!provider.qualification) throw new Error('TRANSIT_QUALIFICATION_REQUIRED');
      registeredTransitCa(provider, prepared.registry);
    }
  }
  assertArchiveIntact(old);
  const layers = await acceptedPolicyLayers(old);
  if (old.acceptedRoot) {
    const { root } = matchedProjectTrust(old);
    if ((await administrativeReadiness(old.workspace.path, root, prepared.project, prepared.registry, layers)).some(path => !path.usable)) throw new Error('ADMINISTRATIVE_PATH_UNUSABLE');
  } else if (old.adminPolicy === 'grant-required') throw new Error('HOST_ROOT_NOT_ACCEPTED');
}
export async function verifyEnrollmentSource(prepared: PreparedOperation): Promise<void> {
  if (prepared.plan.strictActivation) {
    beginStrictEnrollmentCommit(prepared);
    await recheckStrictEnrollment(prepared);
  }
  const old = prepared.view!.registry.projects.find(project => project.id === prepared.project.id)!;
  for (const [subsystem, binding] of Object.entries(prepared.project.routine)) {
    if (objectDigest(binding) === objectDigest(old.routine[subsystem as keyof typeof old.routine] ?? null)) continue;
    const provider = prepared.registry.providers.find(provider => provider.id === binding!.providerRef)!;
    const session = await effectSession(old.workspace.path, subsystem as 'review' | 'job' | 'delivery' | 'custom');
    await verifyRoutineSource(provider, session, { registry: prepared.registry, recheck: () => recheckEnrollment(prepared) });
  }
  if (prepared.plan.strictActivation) for (const tuple of prepared.project.approvals.filter(tuple => tuple.mode === 'independent')) {
    const provider = prepared.registry.providers.find(provider => provider.id === tuple.providerRef);
    if (!provider) throw new Error('APPROVAL_SOURCE_UNSUPPORTED');
    assertApprovalSource(provider, prepared.registry);
    if (provider.kind === 'file') await verifyRoutineSource(provider, await effectSession(old.workspace.path, 'custom'));
  }
}

export async function verifyRoutineSource(provider: HostProvider, session: Session, enrollment?: { registry: HostRegistry; recheck(): Promise<void> }): Promise<void> {
  if (provider.kind === 'hardware') throw new Error('HARDWARE_APPROVAL_LANE_REQUIRED');
  let key: LedgerSigner;
  if (provider.kind === 'file') {
    checkedAncestors(dirname(provider.path), accountPaths().account.uid);
    key = new LedgerSigningKey(parseLedgerPrivateKey(checkedFile(provider.path, accountPaths().account.uid, 16384).toString('utf8')));
  } else if (provider.kind === 'keychain') key = await loadRegisteredNativeKey(provider, session);
  else if (isExportedSource(provider)) {
    const context = maintenanceContext(session.projectDir) ?? readPublicHostContext(session.projectDir, true)!;
    key = await registeredKeySource(provider, session, context.digest, true).load();
  }
  else if (provider.kind === 'transit') {
    const context = maintenanceContext(session.projectDir) ?? readPublicHostContext(session.projectDir, true)!;
    key = await registeredTransitProvider(provider, session, context.digest, enrollment).load();
  }
  else throw new Error('ROUTINE_SOURCE_UNSUPPORTED');
  try { if (key.publicKey !== provider.publicSpkiDer) throw new Error('ENROLLED_SOURCE_KEY_MISMATCH'); }
  finally { await key.dispose(); }
}
