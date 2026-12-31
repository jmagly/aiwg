import { dirname, join, resolve } from 'node:path';
import { readPublicFile } from '../../security/trust-public-file.mjs';
import { parseTrustRoot, publicKeyFingerprint, type ArtifactTrustRoot } from '../../security/artifact-trust.js';
import {
  approvalStatePath, assertClaimScope, assertHumanApprovalHost, canonicalApprovalBytes, consumeHumanApproval,
  createAdoptionApproval, verifyAdoptionApproval, withApprovalPolicyLock, type ApprovalAnchor, type HumanApproval,
} from '../detached-human-approval.js';
import { LedgerSigningKey, parseLedgerPrivateKey } from '../keys.js';
import { assertNoAdoptionHistory, prepareAdoption } from './adopt.js';
import { SUBSYSTEMS, onlyFlags, parseRegistryArgs, required, type RegistryArgs } from './arguments.js';
import { accountPaths, checkedAncestors, checkedFile } from './files.mjs';
import { byteDigest, optionalPublic } from './inventory.js';
import { parseProtectedJson } from './json.mjs';
import { commitOperation, objectDigest, type PreparedOperation } from './operation.js';
import { assertWorkspaceIdentity } from './workspace-identity.mjs';
import { validateRegistry, validateShape } from './schema.mjs';
import type { HostJournal, HostProject, HostRegistry } from './schema-types.js';

const purpose = 'effect.keys.adopt';
const limit = 3 * 1024 * 1024;
type AdoptionPlan = HumanApproval<ReturnType<typeof details>>;
export interface AdoptionProof { plan: AdoptionPlan; signature: string }

async function prepare(argv: string[]) {
  const args = parseRegistryArgs(argv);
  onlyFlags(args, ['workspace', 'tenant', 'project', 'expected-config-digest', 'expected-registry-digest',
    'trust', 'trust-root', 'trust-state', 'expected-root-sha256', 'expected-root-version']);
  if (args.delegations.length || args.flags.has('dry-run') || !['none', 'existing'].includes(required(args, 'trust'))
    || args.groups.some(({ flags }) => !flags.has('dormant') && (flags.get('kind') !== 'file' || flags.has('confirm-loaded-key')))) {
    throw new Error('DETACHED_ADOPTION_REQUIRES_KNOWN_FILE_KEYS');
  }
  args.flags.set('dry-run', true);
  const prepared = await prepareAdoption(args, true);
  validateRegistry(prepared.registry);
  validateShape('plan', prepared.plan);
  return prepared;
}

function details(argv: string[], { plan, project, registry }: Pick<PreparedOperation, 'plan' | 'project' | 'registry'>) {
  const paths = accountPaths();
  const claim = approvalStatePath(plan.attemptId);
  for (const p of registry.projects) for (const root of [p.workspace, p.artifactRoot, p.gitDir]) {
    if (!root) continue;
    for (const host of [dirname(claim), paths.security]) {
      if (host === root.path || host.startsWith(root.path + '/') || root.path.startsWith(host + '/')) throw new Error('WORKSPACE_OVERLAPS_HOST_AUTHORITY');
    }
  }
  const providers = SUBSYSTEMS.flatMap(subsystem => {
    const binding = project.routine[subsystem];
    if (!binding) return [];
    const provider = registry.providers.find(p => p.id === binding.providerRef);
    if (provider?.kind !== 'file' || !provider.publicSpkiDer) throw new Error('DETACHED_ADOPTION_REQUIRES_KNOWN_FILE_KEYS');
    // validateRegistry already excludes workspaces, Git and artifact stores.
    if ([paths.security, dirname(claim)].some(root => provider.path === root || provider.path.startsWith(root + '/'))) throw new Error('EXTERNAL_SIGNING_KEY_REQUIRED');
    return [{ provider, keyId: publicKeyFingerprint(provider.publicSpkiDer) }];
  });
  return { argv, plan, project, providers, writes: { claim, registry: paths.registry, journal: paths.journal,
    snapshots: join(paths.security, 'transactions', 'tx-' + plan.attemptId), registryLock: paths.lock,
    projectLock: join(project.workspace.path, '.aiwg/security/.host-trust.lock') } };
}

function independent(plan: AdoptionPlan, registry: HostRegistry): void {
  if (registry.providers.some(p => publicKeyFingerprint(p.publicSpkiDer) === plan.approverKeyId)) throw new Error('INDEPENDENT_HUMAN_APPROVER_REQUIRED');
}

export async function planDetachedAdoption(argv: string[], trust?: ApprovalAnchor): Promise<Buffer> {
  assertHumanApprovalHost();
  const args = parseRegistryArgs(argv);
  const keyId = args.flags.has('approver-key-id') ? required(args, 'approver-key-id') : undefined;
  const inputs = argv.filter((word, i) => word !== '--plan' && word !== '--approver-key-id' && argv[i - 1] !== '--approver-key-id');
  const prepared = await prepare(inputs);
  const plan = createAdoptionApproval(purpose, prepared.project.id, details(inputs, prepared), keyId, trust,
    prepared.plan.attemptId, prepared.plan.createdAt);
  independent(plan, prepared.registry);
  const bytes = canonicalApprovalBytes(plan);
  parseProtectedJson(bytes, limit);
  return bytes;
}

export function readAdoptionProof(args: RegistryArgs, trust?: ApprovalAnchor): AdoptionProof {
  onlyFlags(args, ['apply-plan', 'approval', 'retry']);
  if (args.groups.length || args.delegations.length || args.flags.has('dry-run')) throw new Error('INVALID_DETACHED_ADOPTION_FLAGS');
  assertHumanApprovalHost();
  const bytes = readPublicFile(resolve(required(args, 'apply-plan')), limit);
  const plan: AdoptionPlan = parseProtectedJson(bytes, limit);
  const signature = readPublicFile(resolve(required(args, 'approval')), 1024).toString('utf8').trim();
  const projectId = plan?.details?.plan?.projectId;
  if (args.flags.has('retry')) {
    assertClaimScope(plan, purpose, projectId, trust);
    checkClaim({ plan, signature });
  } else verifyAdoptionApproval(plan, signature, purpose, projectId, trust);
  if (!Array.isArray(plan.details.argv) || !plan.details.argv.every(word => typeof word === 'string')
    || plan.nonce !== plan.details.plan.attemptId || plan.issuedAt !== plan.details.plan.createdAt) throw new Error('APPROVAL_SCOPE_MISMATCH');
  return { plan, signature };
}

function recheckKeys(plan: AdoptionPlan, project: HostProject, registry: HostRegistry): void {
  independent(plan, registry);
  const { uid } = accountPaths().account;
  for (const binding of Object.values(project.routine)) {
    const provider = registry.providers.find(p => p.id === binding!.providerRef);
    if (provider?.kind !== 'file') throw new Error('DETACHED_ADOPTION_REQUIRES_KNOWN_FILE_KEYS');
    const dir = dirname(provider.path);
    const check = checkedAncestors(dir, uid, dir);
    const key = new LedgerSigningKey(parseLedgerPrivateKey(checkedFile(provider.path, uid, 16384).toString('utf8')));
    check();
    if (key.publicKey !== provider.publicSpkiDer) throw new Error('ADOPT_LOADED_KEY_MISMATCH');
  }
}

function checkFrozen(plan: AdoptionPlan, current: ReturnType<typeof details>, registry: HostRegistry) {
  if (!canonicalApprovalBytes(plan.details).equals(canonicalApprovalBytes(current))) throw new Error('DETACHED_ADOPTION_DRIFT');
  independent(plan, registry);
}

export async function applyDetachedAdoption({ plan, signature }: AdoptionProof, trust?: ApprovalAnchor) {
  verifyAdoptionApproval(plan, signature, purpose, plan.details.plan.projectId, trust);
  const prepared = await prepare(plan.details.argv);
  // Only the signed transaction identity and time survive reconstruction.
  prepared.plan.attemptId = plan.nonce;
  prepared.plan.createdAt = plan.issuedAt;
  const compare = () => checkFrozen(plan, details(plan.details.argv, prepared), prepared.registry);
  compare();
  prepared.detachedPublication = detachedPublication({ plan, signature }, prepared.project, prepared.registry, trust);
  let claimed = false;
  prepared.recheckLocked = () => {
    compare();
    verifyAdoptionApproval(plan, signature, purpose, prepared.project.id, trust);
    recheckKeys(plan, prepared.project, prepared.registry);
    if (!claimed) {
      consumeHumanApproval(plan, signature, purpose, prepared.project.id, prepared.project.workspace.path, trust);
      claimed = true;
    } else checkClaim({ plan, signature });
  };
  return commitOperation(prepared, { method: 'detached-human', planDigest: objectDigest(prepared.plan),
    receiptEffectIds: [], at: new Date().toISOString() });
}

function checkClaim(proof: AdoptionProof) {
  const path = approvalStatePath(proof.plan.nonce), uid = accountPaths().account.uid;
  const check = checkedAncestors(dirname(path), uid, dirname(path));
  if (!checkedFile(path, uid, limit + 1024, true).equals(canonicalApprovalBytes(proof))) throw new Error('HUMAN_APPROVAL_CLAIM_MISMATCH');
  check();
}

export function detachedPublication(proof: AdoptionProof, project: HostProject, registry: HostRegistry, trust?: ApprovalAnchor) {
  return {
    withLock: (publish: () => void) => withApprovalPolicyLock(publish, trust),
    recheck: () => {
      // A policy writer may have delayed publication after the original checks.
      assertWorkspaceIdentity(project);
      checkClaim(proof);
      if (!project.acceptedRoot) assertNoAdoptionHistory(project.workspace.path);
      const { inputPreimages, publications } = proof.plan.details.plan;
      const rootDigest = project.acceptedRoot && 'sha256:' + project.acceptedRoot.rootSha256;
      let root: ArtifactTrustRoot | undefined;
      for (const input of inputPreimages) {
        const bytes = optionalPublic(input.path);
        const actual = bytes ? byteDigest(bytes) : null;
        if (actual !== input.digest && !publications.some(file => file.path === input.path && file.afterDigest === actual)) {
          throw new Error('DETACHED_ADOPTION_DRIFT');
        }
        if (!root && bytes && actual === rootDigest) root = parseTrustRoot(bytes);
      }
      if (project.acceptedRoot && !root) throw new Error('DETACHED_ADOPTION_DRIFT');
      recheckKeys(proof.plan, project, registry);
      // Apply and forward recovery already verified the pinned bytes. Check
      // both validity windows at the same final pre-rename clock sample.
      const at = verifyAdoptionApproval(proof.plan, proof.signature, purpose, project.id, trust);
      if (root && at < Date.parse(root.signed.issuedAt)) throw new Error('HOST_ROOT_NOT_YET_VALID');
      if (root && at >= Date.parse(root.signed.expiresAt)) throw new Error('HOST_ROOT_EXPIRED');
    },
  };
}

export function checkDetachedRecovery(proof: AdoptionProof, journal: HostJournal, registry: HostRegistry, committed: boolean, trust?: ApprovalAnchor) {
  const { plan, signature } = proof;
  if (journal.operation !== 'adopt' || journal.authorization.method !== 'detached-human'
    || journal.id !== 'tx-' + plan.nonce || journal.plan.attemptId !== plan.nonce) throw new Error('DETACHED_RECOVERY_MISMATCH');
  if (committed) assertClaimScope(plan, purpose, journal.projectId, trust);
  else verifyAdoptionApproval(plan, signature, purpose, journal.projectId, trust);
  checkClaim(proof);
  const project = registry.projects.find(p => p.id === journal.projectId)!;
  checkFrozen(plan, details(plan.details.argv, { plan: journal.plan, project, registry }), registry);
  if (committed) return;
  if (!project.acceptedRoot) assertNoAdoptionHistory(project.workspace.path);
  recheckKeys(plan, project, registry);
}
