// Reads repository evidence shapes as data; never opens a ledger, trusts a signature or repairs an index.
import { assertAuthorizationGrant, type AuthorizationGrant } from '../effects/authorization-grant.js';
import { isEffectSchemaValid } from '../effects/schema.js';
import { decodeSegmentLine } from '../effects/records.js';
import { hitlDigest } from './hitl.js';
import { object, finding, preserve, unknownFields, type Plan } from './authorization-adoption-rules.js';
export interface EvidenceGrant { source: string; grant: AuthorizationGrant }
export function inspectAdoptionEvidence(plan: Plan, source: string, text: string): EvidenceGrant[] | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return; }
  const candidate = (grant: unknown): EvidenceGrant[] => {
    if (!object(grant)) return [];
    if (unknownFields(plan, source, grant, ['apiVersion', 'grantId', 'scope', 'constraints', 'grantedBy', 'provenance', 'questionDigest',
      'policyVersion', 'createdAt', 'expiresAt', 'revocation', 'supersedes', 'revokes', 'tier', 'keyId', 'delegationRef', 'signer', 'actionDigest', 'reason', 'reviewRequiredBy', 'approvalProof'])) return [];
    try { assertAuthorizationGrant(grant); }
    catch {
      finding(plan, source, 'grant', 'Grant is malformed, has unknown fields or contains a prohibited scope.'); return [];
    }
    return [{ source, grant }];
  };
  if (object(value) && typeof value.apiVersion === 'string' && value.apiVersion.startsWith('authorization-grant.aiwg.io/')) return candidate(value);
  if (isEffectSchemaValid('hitlReceipt', value)) {
    const receipt = value as { expiresAt?: string; policyVersion: string };
    if (receipt.policyVersion !== plan.policyDigest) finding(plan, source, 'policyVersion', 'Recorded policy digest no longer matches current policy.', 'stale');
    if (receipt.expiresAt && Date.parse(receipt.expiresAt) <= Date.parse(plan.evaluatedAt)) finding(plan, source, 'expiresAt', 'Receipt expired.', 'stale');
    else finding(plan, source, 'scope', 'Digest-only receipt does not reveal exact actor, resources or approval dates; cannot reconstruct scope.');
    plan.unrepresentable.push({ source, field: 'scope', reason: 'Receipt scope digests cannot be inverted into a native grant request.' });
    return [];
  }
  if ((isEffectSchemaValid('authorizationBundle', value) || isEffectSchemaValid('authorizationBundleV2', value))) {
    // A bundled root is not an independent trust pin. Do not silently trust self-signed input.
    finding(plan, source, 'trustRoot', 'Offline bundle needs an independently pinned trust root; signatures are not treated as approval.');
    plan.unrepresentable.push({ source, field: 'trustRoot', reason: 'This plan does not load signer custody or trust files; verify the bundle separately before selecting its grant as evidence.' });
    return [];
  }
  if (object(value) && value.envelope !== undefined) {
    const decoded = decodeSegmentLine(text);
    if ('failure' in decoded) { finding(plan, source, 'envelope', 'Malformed signed effect record.'); return []; }
    if (decoded.statement.predicate.authorizationGrant) return candidate(decoded.statement.predicate.authorizationGrant);
    finding(plan, source, 'predicate', 'Signed record contains no reconstructable grant scope.'); return [];
  }
  if ((isEffectSchemaValid('record', value) || isEffectSchemaValid('recordV2', value))) {
    const record = value as { predicate?: { authorizationGrant?: unknown } };
    return record.predicate?.authorizationGrant ? candidate(record.predicate.authorizationGrant) : [];
  }
  // Existing terminal/admin approval records contain only the digest of the approved write plan.
  if (object(value) && ['terminal', 'administrative'].includes(value.method) && typeof value.inputDigest === 'string') {
    finding(plan, source, 'inputDigest', 'Historical write-plan digest cannot be compared without the exact current write plan.');
    plan.unrepresentable.push({ source, field: 'inputDigest', reason: 'Administrative configuration approval is not a bounded standard operational scope.' });
    return [];
  }
  return undefined;
}
export function currentEvidence(plan: Plan, entry: EvidenceGrant, entries: EvidenceGrant[]): boolean {
  const { source, grant: g } = entry;
  const now = Date.parse(plan.evaluatedAt);
  if (g.revocation.state !== 'active' || g.revokes || entries.some(e => e.grant.revokes === g.grantId || e.grant.supersedes === g.grantId)) {
    finding(plan, source, 'revocation', 'Recorded grant is revoked or superseded.', 'stale'); return false;
  }
  if (now < Date.parse(g.createdAt) || g.expiresAt !== 'until-revoked' && now >= Date.parse(g.expiresAt)) {
    finding(plan, source, 'expiresAt', 'Evidence is outside its recorded time window.', 'stale'); return false;
  }
  if (g.policyVersion !== plan.policyDigest || !g.scope.targets.includes(`workspace:${plan.projectDir}`)) {
    finding(plan, source, 'policyVersion', 'Recorded digest or workspace no longer matches the current target.', 'stale'); return false;
  }
  if (Object.values(g.scope).flat().some(v => /[*?\[\]{}]/.test(v))) {
    finding(plan, source, 'scope', 'Wildcard scope is ambiguous; no proposal is inferred.'); return false;
  }
  if (g.constraints.conditions.length || g.apiVersion !== 'authorization-grant.aiwg.io/v1' && g.tier !== 'standard') {
    preserve(plan, source, 'constraints', 'Conditions or privileged tier require their existing native review path.'); return false;
  }
  if (entries.some(e => e !== entry && e.grant.grantId === g.grantId && hitlDigest(e.grant) !== hitlDigest(g))) {
    finding(plan, source, 'grantId', 'Selected sources conflict for the same grant identity.'); return false;
  }
  return true;
}
