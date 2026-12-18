// First adoption can accept a strict N+1 through the discovered live predecessor's authority.
import { canonicalJson, parseTrustRoot, sha256, verifyRootTransition, type ArtifactTrustRoot } from '../../security/artifact-trust.js';
import { inspectionProgress, parsePublicTrustRoot, validateNextBody } from '../../security/trust-authoring.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
import { validLegacyRoot } from './legacy-root.js';
import { parsePublicTrustState } from './trust-state.js';
import { escapePublicText } from '../../security/trust-authoring-report.js';
import type { HostReapproval } from './schema-types.js';
export function adoptionNext(previousBytes: Buffer, stateBytes: Buffer, candidateBytes: Buffer) {
  if (!validLegacyRoot(previousBytes)) throw new Error('ADOPT_NEXT_PREDECESSOR_INVALID');
  const previous = parseTrustRoot(previousBytes), candidate = parsePublicTrustRoot(candidateBytes);
  validateNextBody(previous, candidate.signed);
  const progress = inspectionProgress(candidate, previous);
  if (!progress.newQuorum?.satisfied || !progress.oldQuorum?.satisfied || progress.missingPossession.length) throw new Error('ROOT_MEMBER_POSSESSION_REQUIRED');
  bootstrapCurrentTrustRoot(candidateBytes, sha256(candidateBytes), 'candidate');
  const transition = verifyRootTransition(previousBytes, candidateBytes, parsePublicTrustState(stateBytes));
  return { root: candidate, state: Buffer.from(canonicalJson(transition.state) + '\n') };
}
// Legacy consent covers only the same principals and canonical delegation bodies in both roots.
// Array entry order deliberately counts as a change, so even reordering drops host approval.
export function unchangedAdoptionApprovals(previous: ArtifactTrustRoot, candidate: ArtifactTrustRoot): ArtifactTrustRoot {
  return { ...previous, signed: { ...previous.signed,
    identities: previous.signed.identities.filter(old => candidate.signed.identities.some(next => canonicalJson(old) === canonicalJson(next))),
    delegations: previous.signed.delegations.filter(old => candidate.signed.delegations.some(next => canonicalJson(old) === canonicalJson(next))) } };
}
export function adoptionApprovalMessage(changes: HostReapproval[]): string {
  const roles = changes.flatMap(change => 'delegationId' in change ? [escapePublicText(JSON.stringify(change.delegationId))] : []);
  return (roles.length ? `Only unchanged delegations retain earlier approvals. Roles staying unapproved on this host: ${roles.join(', ')}. These roles cannot be used for approvals until strict approval enrollment is available. Strict approvals remain off.`
    : 'Earlier approvals stay valid; strict approvals remain off.')
    + '\nAny change to a delegation, including the order of its entries, counts as changed.';
}
