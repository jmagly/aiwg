import { capturePreparationContext } from '../../policy/authorization-prepare-context.js';
import { maintenanceContext } from './trust-maintenance.js';
import { parsePublicTrustState } from './trust-state.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
// Host acceptance and immutable tuples narrow live grants without rewriting their signed legacy evidence.
import { projectControlPath } from '../../config/project-artifacts.js';
import { readPublicHostContext } from '../../security/trust-host-read.mjs';
import { sha256 } from '../../security/artifact-trust.js';
import { optionalPublic } from './inventory.js';
import { archivedApprovalFailure } from './history.js';
import type { AuthorizationGrant } from '../authorization-grant.js';
import type { HostProject } from './schema-types.js';
export function readHostGrantContext(workspace: string, now: string) {
  const prospective = capturePreparationContext(workspace); if (prospective) return prospective;
  const maintenance = maintenanceContext(workspace, now);
  if (maintenance) return maintenance;
  const context = readPublicHostContext(workspace, true)!;
  const accepted = context.project.acceptedRoot;
  if (!accepted) throw new Error('HOST_ROOT_NOT_ACCEPTED');
  let rootBytes: Buffer | null, stateBytes: Buffer | null;
  try {
    rootBytes = optionalPublic(projectControlPath(workspace, 'security/artifact-trust-root.json'));
    stateBytes = optionalPublic(projectControlPath(workspace, 'security/artifact-trust-state.json'));
  } catch { throw new Error('HOST_ROOT_MISMATCH'); }
  if (!rootBytes || !stateBytes || sha256(rootBytes) !== accepted.rootSha256) throw new Error('HOST_ROOT_MISMATCH');
  const root = bootstrapCurrentTrustRoot(rootBytes, accepted.rootSha256, 'accepted', now).root;
  const state = parsePublicTrustState(stateBytes);
  if (root.signed.version !== accepted.version || state.rootSha256 !== sha256(rootBytes) || state.rootVersion !== accepted.version
    || context.project.acceptedStateDigest && context.project.acceptedStateDigest !== `sha256:${sha256(stateBytes)}`
    || Date.parse(now) < Date.parse(state.trustedTime)) throw new Error('HOST_ROOT_MISMATCH');
  if (readPublicHostContext(workspace, true)!.digest !== context.digest) throw new Error('HOST_REGISTRY_CHANGED');
  return { ...context, root };
}
export function hostGrantFailure(project: HostProject, grant: AuthorizationGrant, keyId: string, recordedAt: string): string | null {
  const principal = grant.apiVersion !== 'authorization-grant.aiwg.io/v1' ? grant.signer.principal : undefined;
  const archived = archivedApprovalFailure(project, principal, keyId, grant.createdAt, recordedAt)
    ?? (grant.apiVersion === 'authorization-grant.aiwg.io/v3' ? archivedApprovalFailure(project, principal, grant.keyId, grant.createdAt, recordedAt) : null);
  if (archived) return archived;
  // Authenticated negative records survive every positive-authority format floor.
  if (grant.revokes && grant.revocation.state === 'revoked') return null;
  const modern = grant.apiVersion === 'authorization-grant.aiwg.io/v3';
  const version = modern ? 3 : grant.apiVersion === 'authorization-grant.aiwg.io/v2' ? 2 : 1;
  if (modern && project.approvalPolicy !== 'strict-independent') return 'host-strict-approval-not-active';
  if (!modern && project.approvalPolicy === 'strict-independent') return 'strict-approval-proof-required';
  if (project.formatFloors.some(floor => version < floor.minimumGrantVersion)) return 'host-grant-format-floor';
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v1') return null;
  const tuple = project.approvals.find(tuple => tuple.principal === grant.signer.principal && tuple.tier === grant.tier);
  if (!tuple || !tuple.delegationIds.includes(grant.delegationRef)) return 'host-approval-tuple-missing';
  if (modern && (tuple.mode !== 'independent' || grant.keyId === keyId)) return 'host-independent-approval-required';
  return (modern ? grant.keyId : keyId) !== `sha256:${sha256(Buffer.from(tuple.publicSpkiDer, 'base64'))}` ? 'host-approval-key-mismatch' : null;
}
