import { assertEmergencyRootSeparation } from '../effects/host-registry/strict-key-separation.js';
import { trustSetupGuidance } from './trust-setup-guidance.js';
import { trustInstallPreview } from './trust-install-preview.js';
import { initialApprovals } from '../effects/host-registry/initial-approvals.js';
import { prepareTrustRepin } from './trust-repin.js';
import { acceptedSnapshots } from '../effects/host-registry/trust-maintenance.js';
import { immutableSnapshot } from '../effects/host-registry/immutable-snapshot.js';
import { bootstrapCurrentTrustRoot } from '../effects/host-registry/current-root.js';
// Live trust acceptance shares the registry-last journal and old-authority administrative gate.
import { join } from 'node:path';
import type { ArtifactTrustRoot } from './artifact-trust-types.js';
import { verifyRootTransition, sha256, canonicalJson } from './artifact-trust.js';
import { parsePublicTrustRoot, inspectionProgress, validateNextBody } from './trust-authoring.js';
import { projectControlPath } from '../config/project-artifacts.js';
import { readPublicHostContext } from './trust-host-read.mjs';
import { parseRegistryArgs, absolute, required, onlyFlags } from '../effects/host-registry/arguments.js';
import { optionalPublic, byteDigest } from '../effects/host-registry/inventory.js';
import { readJevRegistry } from '../effects/host-registry/store.mjs';
import { accountPaths } from '../effects/host-registry/files.mjs';
import { administrativeReadiness, acceptedPolicyLayers, hostAction } from '../effects/host-registry/administrative.js';
import { repairedState, parsePublicTrustState } from '../effects/host-registry/trust-state.js';
import { assertReplacementHistory } from '../effects/host-registry/history.js';
import { newPlan, objectDigest, sealOperation, operationOutput, commitOperation, type PreparedOperation } from '../effects/host-registry/operation.js';
import { selectedProposal } from '../effects/host-registry/proposal-selection.js';
import { resumeHostOperation } from '../effects/host-registry/recovery.js';
import { rootQuorumRevocation } from '../effects/host-registry/root-quorum.js';
import { isPureRevocationAppend } from './trust-root-diff.js';
import { authorizeOperation } from '../effects/host-registry/authorize.js';
import { hostResult } from './trust-authoring-report.js';
import { registryErrorCode } from '../effects/host-registry/status.js';
import { signingPreflight } from '../effects/host-registry/environment.mjs';
import type { RegistryInteraction } from '../effects/host-registry/terminal.js';
import type { HostAdministrativePath, HostOutput } from '../effects/host-registry/schema-types.js';
export interface PairedTrustInstallRequest {
  operation: 'bootstrap' | 'update' | 'repin';
  workspace: string;
  args: readonly string[];
  interaction?: RegistryInteraction;
  /** Internal enrollment composition; never populated from CLI or tool JSON. */
  configureProject?: (project: import('../effects/host-registry/schema-types.js').HostProject, root: ArtifactTrustRoot) => void;
}
export async function prepareTrustInstall(request: PairedTrustInstallRequest): Promise<PreparedOperation> {
  signingPreflight();
  const args = parseRegistryArgs(request.args[0] === 'trust' ? request.args.slice(2) : request.args);
  if (request.operation === 'repin') return prepareTrustRepin(request.workspace, args);
  onlyFlags(args, ['workspace', 'root', 'fingerprint', 'next', 'expected-registry-digest', 'expected-root-sha256', 'expected-installed-root-sha256', 'expected-state-file-digest',
    'interactive', 'grant', 'authorize', 'first-enrollment', 'ack-first-enrollment-no-admin', 'repair-state', 'accept-forward']);
  if (args.groups.length || args.delegations.length) throw new Error('Unexpected trust installation groups');
  const incompatible = args.flags.has('repair-state') ? ['root', 'next', 'fingerprint', 'accept-forward', 'first-enrollment', 'ack-first-enrollment-no-admin']
    : request.operation === 'bootstrap' ? ['next', 'accept-forward'] : ['root', 'first-enrollment', 'ack-first-enrollment-no-admin'];
  if (incompatible.some(flag => args.flags.has(flag)) || args.flags.has('repair-state') && request.operation !== 'update') throw new Error('Unexpected trust installation flag combination');
  const expectedRegistry = args.flags.has('repair-state') || args.flags.has('accept-forward') ? args.flags.get('expected-registry-digest') : required(args, 'expected-registry-digest');
  const context = readPublicHostContext(request.workspace, true)!;
  const view = await readJevRegistry();
  if (!view || view.digest !== context.digest || expectedRegistry && expectedRegistry !== view.digest) throw new Error('REGISTRY_CAS_CONFLICT');
  const registry = structuredClone(view.registry); registry.revision++;
  const project = registry.projects.find(p => p.id === context.project.id)!;
  if (request.operation === 'bootstrap' && project.acceptedRoot) throw new Error('ROOT_ALREADY_ACCEPTED: use --next with trust update');
  const rootFile = projectControlPath(request.workspace, 'security/artifact-trust-root.json'), stateFile = projectControlPath(request.workspace, 'security/artifact-trust-state.json');
  const beforeRoot = optionalPublic(rootFile), beforeState = optionalPublic(stateFile);
  let afterRoot: Buffer, afterState: Buffer;
  let candidate: ArtifactTrustRoot;
  let pureRevocation = false;
  let previousBytes: Buffer | undefined, previousStateBytes: Buffer | undefined;
  const forward = args.flags.has('accept-forward');
  if (forward && (request.operation !== 'update' || args.flags.has('repair-state'))) throw new Error('FORWARD_UPDATE_ONLY');
  const repair = args.flags.has('repair-state');
  if (repair) {
    if (!project.acceptedRoot || !beforeRoot || sha256(beforeRoot) !== project.acceptedRoot.rootSha256
      || required(args, 'expected-root-sha256') !== project.acceptedRoot.rootSha256
      || required(args, 'expected-state-file-digest') !== (beforeState ? byteDigest(beforeState) : 'absent')) throw new Error('HOST_ROOT_MISMATCH');
    candidate = bootstrapCurrentTrustRoot(beforeRoot, project.acceptedRoot.rootSha256, 'accepted').root;
    if (candidate.signed.version !== project.acceptedRoot.version) throw new Error('HOST_ROOT_MISMATCH');
    afterRoot = beforeRoot;
    const snapshots = beforeState ? [beforeState] : [];
    if (project.acceptedStateDigest) {
      const snapshotPath = join(accountPaths().security, 'states', `${project.acceptedStateDigest.slice(7)}.json`);
      const snapshot = optionalPublic(snapshotPath);
      if (!snapshot || byteDigest(snapshot) !== project.acceptedStateDigest) throw new Error('ACCEPTED_STATE_SNAPSHOT_INVALID');
      snapshots.push(snapshot);
    } else if (!beforeState) throw new Error('ACCEPTED_STATE_SNAPSHOT_REQUIRED: restore verified state before repair');
    // Digest-bound accepted state history is the only source of missing trusted channels/time.
    const oldState = context.project.acceptedRoot;
    if (!oldState) throw new Error('HOST_ROOT_NOT_ACCEPTED');
    afterState = Buffer.from(canonicalJson(repairedState(beforeRoot, snapshots, 'accepted')) + '\n');
  } else {
    const candidatePath = absolute(args, request.operation === 'bootstrap' ? 'root' : 'next');
    const bytes = optionalPublic(candidatePath); if (!bytes) throw new Error('TRUST_CANDIDATE_MISSING');
    afterRoot = bytes; candidate = parsePublicTrustRoot(bytes);
    const fingerprint = forward ? required(args, 'expected-installed-root-sha256') : required(args, 'fingerprint');
    if (sha256(bytes) !== fingerprint || forward && args.flags.has('fingerprint') && args.flags.get('fingerprint') !== sha256(bytes)) throw new Error('ROOT_FINGERPRINT_MISMATCH');
    let previous: ArtifactTrustRoot | undefined;
    if (project.acceptedRoot) {
      if (forward) {
        const old = acceptedSnapshots(context.project); previousBytes = old.rootBytes; previousStateBytes = old.stateBytes;
        if (!beforeState || !beforeRoot || ![sha256(bytes), project.acceptedRoot.rootSha256].includes(sha256(beforeRoot))) throw new Error('FORWARD_LIVE_CANDIDATE_MISMATCH');
        const observed = parsePublicTrustState(beforeState);
        if (observed.rootSha256 !== sha256(bytes) || observed.rootVersion !== candidate.signed.version) throw new Error('FORWARD_LIVE_STATE_MISMATCH');
      } else {
        if (!beforeRoot || !beforeState || sha256(beforeRoot) !== project.acceptedRoot.rootSha256) throw new Error('HOST_ROOT_MISMATCH');
        previousBytes = beforeRoot; previousStateBytes = beforeState;
      }
      previous = parsePublicTrustRoot(previousBytes!);
      const state = parsePublicTrustState(previousStateBytes!);
      if (state.rootSha256 !== project.acceptedRoot.rootSha256 || state.rootVersion !== project.acceptedRoot.version) throw new Error('HOST_ROOT_MISMATCH');
      if (!forward && required(args, 'expected-installed-root-sha256') !== project.acceptedRoot.rootSha256) throw new Error('ROOT_PREIMAGE_CONFLICT');
      validateNextBody(previous, candidate.signed);
      pureRevocation = isPureRevocationAppend(previous, candidate);
      const transition = verifyRootTransition(previousBytes!, bytes, state);
      afterState = Buffer.from(canonicalJson(forward ? repairedState(bytes, [previousStateBytes!, beforeState!], 'candidate') : transition.state) + '\n');
    } else {
      if (!args.flags.has('first-enrollment') || !args.flags.has('ack-first-enrollment-no-admin') || !args.flags.has('interactive')) throw new Error('FIRST_ENROLLMENT_ACKNOWLEDGEMENT_REQUIRED');
      if (beforeRoot || beforeState) throw new Error('FIRST_INSTALL_REQUIRES_ABSENT_LIVE_PAIR: adopt the existing pair first');
      afterState = Buffer.from(canonicalJson(bootstrapCurrentTrustRoot(bytes, fingerprint, 'initial').state) + '\n');
    }
    const progress = inspectionProgress(candidate, previous);
    const requiredMembers = previous ? candidate.signed.root.keyIds.filter(id => !previous!.signed.root.keyIds.includes(id)) : candidate.signed.root.keyIds;
    if (!progress.newQuorum?.satisfied || previous && !progress.oldQuorum?.satisfied || requiredMembers.some(id => !progress.newQuorum!.validIdentityIds.includes(id))) throw new Error('ROOT_MEMBER_POSSESSION_REQUIRED');
    assertReplacementHistory(project, candidate);
    if (!context.project.acceptedRoot) project.approvals = initialApprovals(project, registry, candidate);
    project.acceptedRoot = { rootSha256: sha256(bytes), version: candidate.signed.version };
  }
  project.acceptedStateDigest = byteDigest(afterState);
  request.configureProject?.(project, candidate);
  assertEmergencyRootSeparation(registry, candidate);
  const layers = await acceptedPolicyLayers(context.project);
  const paths = await administrativeReadiness(request.workspace, candidate, project, registry, layers);
  if (!pureRevocation && paths.some(path => !path.usable)) throw new Error(`ADMINISTRATIVE_PATH_UNUSABLE: ${JSON.stringify(paths)}`);
  const plan = newPlan(repair ? 'repair-state' : project.acceptedRoot && context.project.acceptedRoot ? 'update' : 'install', project, view, registry, byteDigest(beforeRoot ?? Buffer.alloc(0)));
  if (forward) plan.acceptForward = true;
  plan.categories = ['admin.delegation.write']; plan.resources = hostAction(project, 'admin.delegation.write', objectDigest(plan)).resources;
  plan.affectedProjects[0].categories = plan.categories; plan.affectedProjects[0].resources = plan.resources;
  const files: PreparedOperation['files'] = [
    ...(repair ? [] : [{ path: rootFile, before: beforeRoot, after: afterRoot }]), { path: stateFile, before: beforeState, after: afterState },
    ...([[afterRoot, 'roots'], [afterState, 'states']] as const).map(([bytes, kind]) => {
      const path = join(accountPaths().security, kind, `${sha256(bytes)}.json`); return immutableSnapshot(path, bytes);
    }),
  ];
  const prepared: PreparedOperation = { registry, plan, files, project, view, recheck: async () => {
    bootstrapCurrentTrustRoot(afterRoot, sha256(afterRoot), repair ? 'accepted' : context.project.acceptedRoot ? 'candidate' : 'initial');
    assertEmergencyRootSeparation(registry, candidate);
    if (!repair && context.project.acceptedRoot && previousBytes && previousStateBytes) {
      bootstrapCurrentTrustRoot(previousBytes, context.project.acceptedRoot.rootSha256, 'accepted');
      verifyRootTransition(previousBytes, afterRoot, parsePublicTrustState(previousStateBytes));
    }
    const current = await acceptedPolicyLayers(context.project);
    if (objectDigest(current) !== objectDigest(layers)) throw new Error('HOST_POLICY_CHANGED');
    const readiness = await administrativeReadiness(request.workspace, candidate, project, registry, current);
    if (!pureRevocation && readiness.some(path => !path.usable)) throw new Error('ADMINISTRATIVE_PATH_UNUSABLE');
  } };
  sealOperation(prepared); return prepared;
}
async function applyAcceptedTrust(request: PairedTrustInstallRequest): Promise<HostOutput> {
  const args = parseRegistryArgs(request.args[0] === 'trust' ? request.args.slice(2) : request.args);
  if (args.flags.has('retry')) return resumeHostOperation(args, request.interaction);
  const prepared = await selectedProposal(request.workspace, args) ?? await prepareTrustInstall(request);
  if (!['install', 'update', 'repair-state', 'repin'].includes(prepared.plan.operation)
    || (request.operation === 'repin') !== (prepared.plan.operation === 'repin')) throw new Error('PROPOSAL_OPERATION_MISMATCH');
  if (args.flags.has('dry-run')) {
    const result = operationOutput(prepared, true);
    trustInstallPreview(result, prepared, request.args);
    return result;
  }
  if (rootQuorumRevocation(prepared)) {
    const result = await commitOperation(prepared, { method: 'root-quorum-revocation', planDigest: objectDigest(prepared.plan), receiptEffectIds: [], at: new Date().toISOString() });
    result.reason = 'ROOT_QUORUM_REVOCATION_ACCEPTED'; result.earlierApprovalsPreserved = false;
    result.reasonDetail = 'Appended revocations may remove the last administrative maintenance path.';
    return result;
  }
  return authorizeOperation(prepared, args, request.interaction);
}
export async function usableAdministrativePaths(workspace: string, candidate: ArtifactTrustRoot): Promise<HostAdministrativePath[]> {
  const context = readPublicHostContext(workspace, true)!;
  return administrativeReadiness(workspace, candidate, context.project, context.registry);
}

export async function installAcceptedTrust(request: PairedTrustInstallRequest): Promise<HostOutput> {
  try { return await applyAcceptedTrust(request); }
  catch (error) {
    const detail = error instanceof Error ? error.message : 'Trust installation refused';
    const reason = /^[A-Z][A-Z0-9_]{0,127}(?=:|$)/.exec(detail)?.[0] ?? 'TRUST_INSTALL_REFUSED';
    const result = hostResult(request.operation === 'bootstrap' ? 'install' : request.operation, reason, registryErrorCode(error));
    result.reasonDetail = error instanceof Error ? error.message : 'Trust installation refused';
    result.remediationArgv = ['aiwg', 'effect', 'keys', 'inspect', '--workspace', request.workspace, '--format', 'json'];
    trustSetupGuidance(result, request.workspace);
    return result;
  }
}
