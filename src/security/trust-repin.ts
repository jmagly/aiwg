import { assertEmergencyRootSeparation } from '../effects/host-registry/strict-key-separation.js';
// Expired accepted-root replacement uses the existing paired journal and terminal authority gate.
import { escapePublicText } from './trust-authoring-report.js';
import { changedDelegations } from './trust-delegation-review.js';
import { join } from 'node:path';
import { canonicalJson, parseTrustRoot, sha256 } from './artifact-trust.js';
import { parsePublicTrustRoot, inspectionProgress } from './trust-authoring.js';
import { projectControlPath } from '../config/project-artifacts.js';
import { readPublicHostContext } from './trust-host-read.mjs';
import { bootstrapCurrentTrustRoot } from '../effects/host-registry/current-root.js';
import { parsePublicTrustState, repairedState } from '../effects/host-registry/trust-state.js';
import { optionalPublic, byteDigest } from '../effects/host-registry/inventory.js';
import { absolute, required, onlyFlags, type RegistryArgs } from '../effects/host-registry/arguments.js';
import { accountPaths, checkedFile } from '../effects/host-registry/files.mjs';
import { readJevRegistry } from '../effects/host-registry/store.mjs';
import { assertReplacementHistory } from '../effects/host-registry/history.js';
import { acceptedPolicyLayers, administrativeReadiness, hostAction } from '../effects/host-registry/administrative.js';
import { immutableSnapshot } from '../effects/host-registry/immutable-snapshot.js';
import { newPlan, objectDigest, sealOperation, type PreparedOperation } from '../effects/host-registry/operation.js';
import { signingPreflight } from '../effects/host-registry/environment.mjs';
import type { HostProject } from '../effects/host-registry/schema-types.js';

function repinPair(project: HostProject, previousBytes: Buffer, stateBytes: Buffer, candidateBytes: Buffer,
  pinSource: string, ackSameComputer: boolean, acknowledgement: string | null, allowPreview = false) {
  if (!project.acceptedRoot || project.adminPolicy !== 'terminal-or-grant') throw new Error('EXPIRED_ROOT_REPIN_AUTHORITY_UNAVAILABLE');
  if (!['same-computer', 'checked-elsewhere'].includes(pinSource) || (pinSource === 'same-computer') !== ackSameComputer) throw new Error('PIN_SOURCE_ACKNOWLEDGEMENT_REQUIRED');
  const previous = parseTrustRoot(previousBytes), state = parsePublicTrustState(stateBytes), now = new Date().toISOString();
  // Historical verification proves the old signatures without pretending that expired authority is current.
  bootstrapCurrentTrustRoot(previousBytes, project.acceptedRoot.rootSha256, 'accepted', previous.signed.issuedAt);
  if (sha256(previousBytes) !== project.acceptedRoot.rootSha256 || previous.signed.version !== project.acceptedRoot.version
    || state.rootSha256 !== project.acceptedRoot.rootSha256 || state.rootVersion !== project.acceptedRoot.version
    || !project.acceptedStateDigest || byteDigest(stateBytes) !== project.acceptedStateDigest) throw new Error('HOST_ROOT_MISMATCH');
  if (Date.parse(now) < Date.parse(previous.signed.expiresAt)) throw new Error('REPIN_REQUIRES_EXPIRED_ROOT');
  if (Date.parse(state.trustedTime) > Date.parse(now)) throw new Error('TRUSTED_TIME_ROLLBACK');
  parsePublicTrustRoot(candidateBytes);
  const candidate = bootstrapCurrentTrustRoot(candidateBytes, sha256(candidateBytes), 'candidate', now).root;
  if (candidate.signed.version !== previous.signed.version + 1 || Date.parse(candidate.signed.issuedAt) <= Date.parse(previous.signed.issuedAt)
    || Date.parse(candidate.signed.issuedAt) < Date.parse(state.trustedTime)) throw new Error('REPIN_REQUIRES_FORWARD_VERSION_AND_TIME');
  for (const identity of previous.signed.identities) {
    if (canonicalJson(candidate.signed.identities.find(i => i.id === identity.id)) !== canonicalJson(identity)) throw new Error('REPIN_IDENTITY_HISTORY_CHANGED');
  }
  const progress = inspectionProgress(candidate);
  if (!progress.newQuorum?.satisfied || candidate.signed.root.keyIds.some(id => !progress.newQuorum!.validIdentityIds.includes(id))) throw new Error('ROOT_MEMBER_POSSESSION_REQUIRED');
  assertReplacementHistory(project, candidate);
  const dropped = previous.signed.revocations.filter(old => !candidate.signed.revocations.some(next => canonicalJson(old) === canonicalJson(next))).map(entry => escapePublicText(canonicalJson(entry)));
  const expected = dropped.length ? objectDigest({ previousRoot: byteDigest(previousBytes), previousState: byteDigest(stateBytes),
    candidate: byteDigest(candidateBytes), fingerprint: sha256(candidateBytes), pinSource, droppedRevocations: dropped }) : null;
  if (acknowledgement !== expected && !(allowPreview && !acknowledgement)) throw new Error(`DROPPED_REVOCATIONS_ACKNOWLEDGEMENT_REQUIRED: --ack-dropped-revocations ${expected}`);
  return { previous, candidate, state: Buffer.from(canonicalJson(repairedState(candidateBytes, [stateBytes], 'candidate', now)) + '\n'), dropped, expected };
}

export async function prepareTrustRepin(workspace: string, args: RegistryArgs): Promise<PreparedOperation> {
  signingPreflight();
  onlyFlags(args, ['workspace', 'root', 'previous-root', 'fingerprint', 'pin-source', 'ack-same-computer', 'ack-dropped-revocations', 'expected-registry-digest', 'interactive', 'authorize']);
  if (args.groups.length || args.delegations.length) throw new Error('Unexpected repin groups');
  const context = readPublicHostContext(workspace, true)!, view = await readJevRegistry();
  if (!view || view.digest !== context.digest || args.flags.has('expected-registry-digest') && required(args, 'expected-registry-digest') !== view.digest) throw new Error('REGISTRY_CAS_CONFLICT');
  const old = context.project;
  const rootPath = projectControlPath(workspace, 'security/artifact-trust-root.json'), statePath = projectControlPath(workspace, 'security/artifact-trust-state.json');
  const previousPath = absolute(args, 'previous-root'), candidatePath = absolute(args, 'root');
  const previous = optionalPublic(previousPath), candidate = optionalPublic(candidatePath), beforeRoot = optionalPublic(rootPath), beforeState = optionalPublic(statePath);
  if (!previous || !candidate || !beforeRoot || !beforeState || !previous.equals(beforeRoot)) throw new Error('HOST_ROOT_MISMATCH');
  if (sha256(candidate) !== required(args, 'fingerprint')) throw new Error('ROOT_FINGERPRINT_MISMATCH');
  const pinSource = required(args, 'pin-source'), ack = args.flags.has('ack-dropped-revocations') ? required(args, 'ack-dropped-revocations') : null;
  const checked = repinPair(old, beforeRoot, beforeState, candidate, pinSource, args.flags.has('ack-same-computer'), ack, args.flags.has('dry-run'));
  const registry = structuredClone(view.registry); registry.revision++;
  const project = registry.projects.find(p => p.id === old.id)!;
  project.acceptedRoot = { rootSha256: sha256(candidate), version: checked.candidate.signed.version };
  project.acceptedStateDigest = byteDigest(checked.state);
  const plan = newPlan('repin', project, view, registry, '');
  plan.repin = { pinSource: pinSource as 'same-computer' | 'checked-elsewhere', ackSameComputer: args.flags.has('ack-same-computer'), droppedRevocations: checked.dropped, changedDelegations: changedDelegations(checked.previous, checked.candidate), acknowledgement: ack, requiredAcknowledgement: checked.expected };
  plan.categories = ['admin.delegation.write']; plan.resources = hostAction(project, 'admin.delegation.write', objectDigest(plan)).resources;
  plan.affectedProjects[0].categories = plan.categories; plan.affectedProjects[0].resources = plan.resources;
  plan.inputPreimages.push(...[previousPath, candidatePath].map(path => ({ path, digest: byteDigest(path === previousPath ? previous : candidate) })));
  const files: PreparedOperation['files'] = [{ path: rootPath, before: beforeRoot, after: candidate }, { path: statePath, before: beforeState, after: checked.state }];
  // Keep both previous and new pairs as immutable digest-addressed history, even on a legacy accepted project.
  for (const [bytes, kind] of [[beforeRoot, 'roots'], [beforeState, 'states'], [candidate, 'roots'], [checked.state, 'states']] as const) {
    const path = join(accountPaths().security, kind, `${sha256(bytes)}.json`);
    if (!files.some(file => file.path === path)) files.push(immutableSnapshot(path, bytes));
  }
  const prepared: PreparedOperation = { plan, project, registry, view, files, recheck: async () => recheckTrustRepin(prepared) };
  await recheckTrustRepin(prepared, args.flags.has('dry-run')); sealOperation(prepared);
  return prepared;
}

export async function recheckTrustRepin(prepared: PreparedOperation, preview = false): Promise<void> {
  const { plan, view, files, registry, project } = prepared, old = view?.registry.projects.find(p => p.id === project.id), acceptance = plan.repin;
  if (!old || !acceptance || plan.operation !== 'repin' || plan.categories.join() !== 'admin.delegation.write' || plan.affectedProjects.length !== 1) throw new Error('REPIN_PLAN_INVALID');
  const rootPath = projectControlPath(old.workspace.path, 'security/artifact-trust-root.json'), statePath = projectControlPath(old.workspace.path, 'security/artifact-trust-state.json');
  const root = files.find(file => file.path === rootPath), state = files.find(file => file.path === statePath);
  if (!root?.before || !root.after || !state?.before || !state.after) throw new Error('REPIN_PAIR_MISSING');
  const checked = repinPair(old, root.before, state.before, root.after, acceptance.pinSource, acceptance.ackSameComputer, acceptance.acknowledgement, preview);
  assertEmergencyRootSeparation(registry, checked.candidate);
  if (canonicalJson(acceptance.changedDelegations) !== canonicalJson(changedDelegations(checked.previous, checked.candidate))) throw new Error('REPIN_PLAN_INVALID');
  if (checked.expected !== acceptance.requiredAcknowledgement || canonicalJson(checked.dropped) !== canonicalJson(acceptance.droppedRevocations) || sha256(root.after) !== project.acceptedRoot?.rootSha256
    || checked.candidate.signed.version !== project.acceptedRoot?.version || byteDigest(state.after) !== project.acceptedStateDigest) throw new Error('REPIN_PLAN_INVALID');
  // Preparation time is frozen; later rechecks preserve channels and never slide trustedTime backwards.
  const after = parsePublicTrustState(state.after), before = parsePublicTrustState(state.before);
  if (after.rootSha256 !== sha256(root.after) || after.rootVersion !== checked.candidate.signed.version || Date.parse(after.trustedTime) < Date.parse(before.trustedTime)
    || Date.parse(after.trustedTime) > Date.now() || canonicalJson(after.channels) !== canonicalJson(before.channels)) throw new Error('REPIN_STATE_HISTORY_CHANGED');
  const expected = structuredClone(view!.registry); expected.revision++;
  const row = expected.projects.find(p => p.id === old.id)!; row.acceptedRoot = project.acceptedRoot; row.acceptedStateDigest = project.acceptedStateDigest;
  if (objectDigest(expected) !== objectDigest(registry)) throw new Error('REPIN_MIXED_AUTHORITY_REFUSED');
  // Old state snapshots are verified when present; a different old snapshot cannot be substituted.
  const snapshot = join(accountPaths().security, 'states', `${old.acceptedStateDigest!.slice(7)}.json`);
  const bytes = files.find(file => file.path === snapshot)?.after ?? checkedFile(snapshot, accountPaths().account.uid, 32 * 1024 * 1024);
  if (!bytes.equals(state.before)) throw new Error('REPIN_STATE_HISTORY_CHANGED');
  const layers = await acceptedPolicyLayers(old);
  if ((await administrativeReadiness(old.workspace.path, checked.candidate, project, registry, layers)).some(path => !path.usable)) throw new Error('ADMINISTRATIVE_PATH_UNUSABLE');
}
