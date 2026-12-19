import { loadHitlLayers } from '../policy/hitl-config.js';
import { layeredWorkspaces, exactWorkspaceTargets } from '../policy/authorization-workspaces.js';
// Local bundle use adds accepted host root and approval tuple checks to the portable verifier.
import { canonicalJson } from '../security/artifact-trust.js';
import { readPublicHostContext } from '../security/trust-host-read.mjs';
import { hostGrantFailure, readHostGrantContext } from './host-registry/grant-policy.js';
import { decodeSegmentLine } from './records.js';
import type { AuthorizationBundle } from './authorization-bundle-types.js';
import type { AuthorizationBundlePolicy } from './authorization-bundle-policy.js';
import type { ArtifactTrustRoot } from '../security/artifact-trust.js';

export function bundleGrantRecord(bundle: AuthorizationBundle) {
  const lines = bundle.inclusion.segments.flatMap(segment => segment.lines)
    .filter(line => line.recordHash === bundle.grantRecordHash);
  if (lines.length !== 1) throw new Error('GRANT_EVIDENCE_MISSING');
  const record = decodeSegmentLine(JSON.stringify(lines[0]));
  if ('failure' in record || !record.statement.predicate.authorizationGrant) throw new Error('GRANT_EVIDENCE_MISSING');
  return record;
}

export async function localBundlePolicy(bundle: AuthorizationBundle, pinnedRoot: ArtifactTrustRoot,
  workspace: string | undefined, at: string, role?: Pick<AuthorizationBundlePolicy, 'roleResource' | 'assignment'>) {
  const modern = bundle.schemaVersion === 'aiwg.authorization-bundle.v2';
  if (!workspace) {
    if (modern) throw new Error('HOST_STRICT_APPROVAL_NOT_ACTIVE');
    return undefined;
  }
  // Legacy bundles without an enrolled project retain their public verification behavior.
  if (!modern && !readPublicHostContext(workspace)) return undefined;
  const context = readHostGrantContext(workspace, at);
  const workspaces = layeredWorkspaces(workspace, (await loadHitlLayers(workspace)).layers);
  const check = async () => {
    if (canonicalJson(layeredWorkspaces(workspace, (await loadHitlLayers(workspace)).layers)) !== canonicalJson(workspaces)) throw new Error('WORKSPACE_ASSIGNMENT_MISMATCH');
    const current = readHostGrantContext(workspace, at);
    if (current.digest !== context.digest || canonicalJson(current.root) !== canonicalJson(context.root)) throw new Error('HOST_REGISTRY_CHANGED');
  };
  if (canonicalJson(pinnedRoot) !== canonicalJson(context.root)) throw new Error('HOST_ROOT_MISMATCH');
  const record = bundleGrantRecord(bundle), predicate = record.statement.predicate;
  if (modern && !exactWorkspaceTargets(predicate.authorizationGrant!.scope.targets, workspaces)) throw new Error('WORKSPACE_ASSIGNMENT_MISMATCH');
  const failure = hostGrantFailure(context.project, predicate.authorizationGrant!,
    record.line.envelope.signatures[0].keyid, predicate.recordedAt);
  if (failure) throw new Error(failure.toUpperCase().replaceAll('-', '_'));
  const policy: AuthorizationBundlePolicy | undefined = context.project.approvalPolicy === 'strict-independent'
    ? { approvalPolicy: 'strict-independent', workspace: context.project.workspace.path, workspaces, ...role } : undefined;
  return { policy, recheck: check };
}
