// Verifies compact approvals against accepted public identities, preserving the original proof bytes.
import { verify } from 'node:crypto';
import { canonicalJson, decodeBase64, dssePae, publicKeyFingerprint, publicKeyObject,
  type ArtifactTrustRoot } from '../security/artifact-trust.js';
import type { AuthorizationGrantV3 } from './authorization-grant.js';
import { payloadDigest } from './identity.js';
import { isEffectSchemaValid } from './schema.js';

export const APPROVAL_PAYLOAD_TYPE = 'application/vnd.aiwg.authorization-approval.v1+json';
export const MAX_APPROVAL_PAE_BYTES = 1024;

function paddedBase64(value: string): Buffer {
  const bytes = decodeBase64(value, 'approval');
  if (bytes.toString('base64') !== value) throw new Error('approval-base64');
  return bytes;
}

/** Historical routine identity is the outer signature, never today's active routine key. */
export function approvalProofFailure(root: ArtifactTrustRoot, grant: AuthorizationGrantV3,
  routineKeyId: string, recordedAt: string): string | null {
  try {
    const proof = grant.approvalProof;
    if (!isEffectSchemaValid('authorizationApproval', proof)) return 'approval-proof-schema';
    const bytes = paddedBase64(proof.payload);
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const payload = JSON.parse(json);
    if (canonicalJson(payload) !== json || !isEffectSchemaValid('authorizationApprovalPayload', payload)) return 'approval-proof-encoding';
    if (paddedBase64(payload.nonce).length !== 32) return 'approval-proof-nonce';
    const pae = dssePae(APPROVAL_PAYLOAD_TYPE, bytes);
    if (pae.length > MAX_APPROVAL_PAE_BYTES) return 'approval-proof-size';
    const { approvalProof: _proof, ...body } = grant;
    if (payload.grantDigest !== payloadDigest(canonicalJson(body))) return 'approval-grant-digest';
    if (payload.routineKeyId !== routineKeyId) return 'approval-routine-key';
    const workspaces = grant.scope.targets.filter(t => t.startsWith('workspace:'));
    if (workspaces.length !== 1 || payload.workspaceDigest !== payloadDigest(workspaces[0].slice(10))) return 'approval-workspace';
    const created = Date.parse(grant.createdAt), signed = Date.parse(payload.signedAt), recorded = Date.parse(recordedAt);
    if (!Number.isFinite(recorded) || !(created <= signed && signed <= recorded)) return 'approval-time-order';
    if (grant.expiresAt !== 'until-revoked' && recorded >= Date.parse(grant.expiresAt)) return 'approval-grant-expired';
    const principal = root.signed.identities.find(p => p.id === grant.signer.principal);
    const signature = proof.signatures[0];
    if (!principal || principal.kind !== 'public-key' || principal.algorithm !== 'ed25519'
      || `sha256:${publicKeyFingerprint(principal.publicKey)}` !== grant.keyId
      || signature.keyid !== grant.keyId || grant.signer.keyId !== grant.keyId) return 'approval-key-mismatch';
    const key = publicKeyObject(principal.publicKey);
    if (key.asymmetricKeyType !== 'ed25519') return 'approval-key-mismatch';
    const sig = paddedBase64(signature.sig);
    if (sig.length !== 64 || !verify(null, pae, key, sig)) return 'approval-signature';
    return null;
  } catch { return 'approval-proof-invalid'; }
}

/** Read only after approvalProofFailure succeeded. */
export function approvalSignedAt(grant: AuthorizationGrantV3): string {
  return (JSON.parse(Buffer.from(grant.approvalProof.payload, 'base64').toString('utf8')) as { signedAt: string }).signedAt;
}
