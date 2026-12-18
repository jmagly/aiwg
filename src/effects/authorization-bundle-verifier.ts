import { bundlePolicyFailure, type AuthorizationBundlePolicy } from './authorization-bundle-policy.js';
// Pure offline verification: no filesystem, ledger reads, signing provider or network calls.
import { CustodianLabelError } from '../security/custodian-label.js';
import { canonicalJson, parseTrustRoot, publicKeyFingerprint, trustRootSigningBytes, verifyThresholdSignatures,
  type ArtifactTrustRoot } from '../security/artifact-trust.js';
import { ARTIFACT_VERIFICATION_EXIT_CODES, type ArtifactVerificationStatus } from '../security/artifact-verifier.js';
import { validHitlReceipt } from '../policy/hitl-validation.js';
import { AUTHORIZATION_GRANT_KIND, readAuthorizationGrant } from './authorization-grant.js';
import { grantDelegationFailure, grantKeyRevocationFailure } from './authorization-trust.js';
import { verifyCheckpointInclusion } from './checkpoint-inclusion.js';
import { payloadDigest } from './identity.js';
import { keyringFailure } from './keyring.js';
import { isEffectSchemaValid } from './schema.js';
import { checkpointFailure } from './verify.js';
import type { AuthorizationBundle } from './authorization-bundle-types.js';

export interface AuthorizationBundleResult {
  status: ArtifactVerificationStatus;
  exitCode: number;
  reason: string;
  bundleDigest?: string;
  grantId?: string;
  tier?: string;
  rootVersion?: number;
  checkpointTime?: string;
}

/** The caller supplies an independently pinned root; a bundled self-signed root is never a pin. */
export function verifyAuthorizationBundle(value: unknown, pinnedRoot: ArtifactTrustRoot,
  at = new Date().toISOString(), policy?: AuthorizationBundlePolicy): AuthorizationBundleResult {
  let bundleDigest: string;
  try { bundleDigest = payloadDigest(canonicalJson(value)); }
  catch { return { status: 'malformed', exitCode: ARTIFACT_VERIFICATION_EXIT_CODES.malformed, reason: 'MALFORMED_INPUT' }; }
  const result = (status: ArtifactVerificationStatus, reason: string,
    extra: Partial<AuthorizationBundleResult> = {}): AuthorizationBundleResult => ({
    status, exitCode: ARTIFACT_VERIFICATION_EXIT_CODES[status], reason, bundleDigest, ...extra,
  });
  if ((!isEffectSchemaValid('authorizationBundle', value) && !isEffectSchemaValid('authorizationBundleV2', value)) || !Number.isFinite(Date.parse(at))) {
    return result('malformed', 'MALFORMED_INPUT');
  }
  const bundle = value as AuthorizationBundle;
  let root: ArtifactTrustRoot;
  try {
    root = parseTrustRoot(Buffer.from(canonicalJson(pinnedRoot)));
    for (const identity of root.signed.identities) if (identity.kind === 'public-key') publicKeyFingerprint(identity.publicKey);
    if (canonicalJson(root) !== canonicalJson(bundle.trustRoot) || bundle.rootVersion !== root.signed.version) {
      return result('mismatched', 'TRUST_ROOT_MISMATCH');
    }
  } catch (error) { return result('malformed', error instanceof CustodianLabelError ? error.message : 'MALFORMED_TRUST_ROOT'); }
  if (!verifyThresholdSignatures(trustRootSigningBytes(root), root.signatures, root.signed.root.keyIds,
    root.signed.root.threshold, root.signed.identities).satisfied) return result('unknown-signer', 'TRUST_ROOT_SIGNATURE_INVALID');
  const now = Date.parse(at);
  if (now < Date.parse(root.signed.issuedAt) || now >= Date.parse(root.signed.expiresAt)) return result('expired', 'ROOT_TIME_WINDOW');
  const { checkpoint, keyring } = bundle;
  if (keyringFailure(keyring, checkpoint.scope)) return result('mismatched', 'KEYRING_MISMATCH');
  // Self-signed ring metadata is not trust. A pinned identity anchors the connected,
  // dual-signed chain even after a root transition retires its genesis principal.
  if (!root.signed.identities.some(identity => identity.kind === 'public-key' && identity.algorithm === 'ed25519'
    && keyring.keys.some(key => `sha256:${publicKeyFingerprint(identity.publicKey)}` === key.keyid))) return result('unknown-signer', 'UNKNOWN_SIGNER');
  if (checkpointFailure(checkpoint, keyring, checkpoint.scope)) return result('mismatched', 'CHECKPOINT_MISMATCH');
  if (now < Date.parse(checkpoint.createdAt)) return result('stale', 'CHECKPOINT_FROM_FUTURE');
  let records: ReturnType<typeof verifyCheckpointInclusion>;
  try { records = verifyCheckpointInclusion(checkpoint, keyring, bundle.inclusion); }
  catch { return result('mismatched', 'CHECKPOINT_INCLUSION_MISMATCH'); }
  const selected = records.find(record => record.line.recordHash === bundle.grantRecordHash);
  const predicate = selected?.statement.predicate;
  if (!selected || predicate?.kind !== AUTHORIZATION_GRANT_KIND || predicate.phase !== 'intent' || !predicate.authorizationGrant) {
    return result('offline-evidence-missing', 'GRANT_EVIDENCE_MISSING');
  }
  const grant = predicate.authorizationGrant;
  const policyFailure = bundlePolicyFailure(bundle.schemaVersion, grant, policy);
  if (policyFailure) return result('policy-denied', policyFailure);
  const keyId = selected.line.envelope.signatures[0].keyid;
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v3' && keyId === grant.keyId) return result('policy-denied', 'INDEPENDENT_APPROVAL_REQUIRED');
  const extra = { grantId: grant.grantId, tier: readAuthorizationGrant(grant).tier,
    rootVersion: root.signed.version, checkpointTime: checkpoint.createdAt };
  if (checkpoint.signatures.some(signature => grantKeyRevocationFailure(root, grant,
    signature.keyid, checkpoint.createdAt, at))) return result('revoked', 'KEY_REVOKED', extra);
  const authority = grantDelegationFailure(root, grant, keyId, predicate.recordedAt, at);
  if (authority?.includes('key-revoked')) return result('revoked', 'KEY_REVOKED', extra);
  if (authority) return result('policy-denied', 'SIGNER_OUTSIDE_SCOPE', extra);
  // An unanchored legacy grant has no principal/delegation chain and is not portable authority.
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v1') return result('policy-denied', 'NO_AUTHORIZED_DELEGATION', extra);
  if (Date.parse(grant.createdAt) > now || (grant.expiresAt !== 'until-revoked' && now >= Date.parse(grant.expiresAt))) {
    return result('expired', 'GRANT_TIME_WINDOW', extra);
  }
  // Only authenticated, delegated revocation records may remove authority.
  for (const record of records) {
    const p = record.statement.predicate;
    const g = p.authorizationGrant;
    if (!g || p.kind !== AUTHORIZATION_GRANT_KIND || p.phase !== 'intent' || Date.parse(p.recordedAt) > now) continue;
    if (grantDelegationFailure(root, g, record.line.envelope.signatures[0].keyid, p.recordedAt, at)) continue;
    if (g.revokes === grant.grantId || g.supersedes === grant.grantId || g.grantId === grant.grantId
      && (g.revokes || g.revocation.state === 'revoked')) return result('revoked', 'GRANT_REVOKED', extra);
  }
  if (bundle.receipt) {
    const bytes = Buffer.from(bundle.receipt.bytes, 'base64');
    const digest = payloadDigest(bytes);
    const receiptLine = records.find(record => record.line.recordHash === bundle.receipt!.recordHash);
    const receiptRecord = receiptLine?.statement.predicate;
    try {
      const receipt = JSON.parse(bytes.toString('utf8'));
      if (bytes.toString('base64') !== bundle.receipt.bytes || !validHitlReceipt(receipt)
        || receipt.authorizationGrant?.grantId !== grant.grantId || receipt.authorizationGrant?.effectId !== predicate.effectId
        || receipt.authorizationGrant?.recordHash !== selected.line.recordHash || receipt.decision !== 'auto-authorized'
        || receiptRecord?.kind !== 'file.digest' || receiptRecord.phase !== 'intent'
        || receiptRecord.payloadDigest !== digest || receiptRecord.context?.receiptDigest !== digest) {
        return result('mismatched', 'RECEIPT_BINDING_MISMATCH', extra);
      }
      if (receiptLine!.line.envelope.signatures.some(signature => grantKeyRevocationFailure(root, grant,
        signature.keyid, receiptRecord!.recordedAt, at))) return result('revoked', 'KEY_REVOKED', extra);
      if (!receipt.expiresAt || now >= Date.parse(receipt.expiresAt)) return result('expired', 'ATTESTATION_TIME_WINDOW', extra);
    } catch { return result('malformed', 'MALFORMED_RECEIPT', extra); }
  }
  if (now - Date.parse(checkpoint.createdAt) > root.signed.policy.maxFreezeSeconds * 1000) return result('stale', 'CHECKPOINT_FRESHNESS', extra);
  return result('verified', 'VERIFIED', extra);
}
