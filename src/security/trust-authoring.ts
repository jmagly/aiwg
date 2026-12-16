// Public-only trust draft construction, signature readiness and immutable transitions.
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { findPackageRoot } from '../cli/find-package-root.js';
import { ARTIFACT_TRUST_ROOT_MEDIA_TYPE, canonicalJson, isRecord, scopeContains, sha256,
  trustRootSigningBytes, verifyBytes, decodeBase64, publicKeyFingerprint,
  verifyThresholdSignatures,
  validateTrustRoot,
  type ArtifactTrustRoot, type ArtifactTrustRootSigned, type PublicKeyTrustIdentity } from './artifact-trust.js';
import { publicKeyAuthority } from './artifact-trust-validation.js';
import { authorizationScopeContains } from './authorization-scope.js';
import { normalizeCustodianLabel } from './custodian-label.js';
import { exactRoleResource } from './exact-role-authority.js';
import { parsePublicJson, utcDate } from './trust-public-io.js';
import type { HostSignatureProgress } from '../effects/host-registry/schema-types.js';

export const DRAFT_TYPE = 'application/vnd.aiwg.artifact-trust-draft.v1+json';
export interface TrustDraft {
  mediaType: typeof DRAFT_TYPE;
  schemaVersion: 'aiwg.artifact-trust-draft.v1';
  signed: ArtifactTrustRootSigned;
  base: { rootVersion: number; rootSha256: string } | null;
  roleInputs: Array<{ delegationRef: string; roleFile: string; roleSha256: string; agent: string; repo: string; environment: string }>;
  hostKeyId: string | null;
  signatures: Array<{ identityId: string; sig: string }>;
}
export const asRoot = (draft: Pick<TrustDraft, 'signed' | 'signatures'>): ArtifactTrustRoot => ({
  mediaType: ARTIFACT_TRUST_ROOT_MEDIA_TYPE, signed: draft.signed, signatures: draft.signatures,
});
export function parsePublicTrustRoot(bytes: Uint8Array): ArtifactTrustRoot {
  const root = parsePublicJson(bytes) as ArtifactTrustRoot;
  if (!isRecord(root) || !isRecord(root.signed)) throw new Error('Invalid public trust root');
  validateAuthoringBody(root.signed);
  validateTrustRoot(root);
  return root;
}
export function publicIdentity(id: string, group: string, bytes: Uint8Array): PublicKeyTrustIdentity {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id)) throw new Error('Invalid public identity ID');
  const raw = Buffer.from(bytes);
  let inputDer = raw;
  if (raw.includes(Buffer.from('-----'))) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\r?\n?$/.test(text)) throw new Error('Only public SPKI input is supported');
    inputDer = Buffer.from(text.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\r|\n/g, ''), 'base64');
  }
  const ed = inputDer.length === 44 && inputDer.subarray(0, 12).equals(Buffer.from('302a300506032b6570032100', 'hex'));
  const ec = inputDer.length === 91 && inputDer.subarray(0, 27).equals(Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex'));
  if (!ed && !ec) throw new Error('Authoring supports pure Ed25519 or uncompressed named P-256 SPKI');
  const key = createPublicKey({ key: inputDer, type: 'spki', format: 'der' });
  const der = key.export({ format: 'der', type: 'spki' });
  if (!der.equals(inputDer)) throw new Error('Expected exact DER SPKI');
  const algorithm = key.asymmetricKeyType === 'ed25519' ? 'ed25519'
    : key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? 'ecdsa-p256-sha256' : null;
  if (!algorithm || (algorithm === 'ecdsa-p256-sha256' && der[der.length - 65] !== 4)) throw new Error('Authoring supports Ed25519 or uncompressed named P-256 SPKI');
  const normalized = normalizeCustodianLabel(group);
  if (normalized.length > 256 || /[^\x20-\x7e]/.test(normalized)) throw new Error('New custodian labels must be bounded ASCII');
  return { id, independenceGroup: normalized, kind: 'public-key', algorithm, publicKey: der.toString('base64') };
}

let bodyValidator: ReturnType<Ajv2020['compile']> | undefined;
export function validateAuthoringBody(signed: ArtifactTrustRootSigned): void {
  if (!bodyValidator) {
    const root = findPackageRoot(dirname(fileURLToPath(import.meta.url)));
    if (!root) throw new Error('Trust schema unavailable');
    const schema = JSON.parse(readFileSync(join(root, 'schemas/security/aiwg-artifact-trust-root.v1.schema.json'), 'utf8'));
    const ajv = new Ajv2020({ strict: true }); addFormats(ajv); ajv.addSchema(schema);
    bodyValidator = ajv.compile({ $ref: `${schema.$id}#/properties/signed` });
  }
  if (!bodyValidator(signed)) throw new Error('Invalid signed trust body');
  if (!Number.isSafeInteger(signed.version) || signed.identities.length > 1024 || signed.delegations.length > 1024 || signed.revocations.length > 1024) throw new Error('Trust body limits exceeded');
  if (utcDate(signed.expiresAt) <= utcDate(signed.issuedAt)) throw new Error('Root expiry must follow issuance');
  const ids = new Map(signed.identities.map(identity => [identity.id, identity]));
  if (ids.size !== signed.identities.length) throw new Error('Duplicate identity');
  const authorities = new Set<string>();
  for (const identity of signed.identities) {
    if (identity.kind !== 'public-key') continue;
    // Gate public containers before the legacy permissive importer is reached.
    const raw = identity.publicKey.startsWith('-----') ? Buffer.from(identity.publicKey) : decodeBase64(identity.publicKey, 'public SPKI');
    let key;
    if (identity.publicKey.startsWith('-----')) {
      if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\r?\n?$/.test(identity.publicKey)) throw new Error('Only public SPKI input is supported');
      key = createPublicKey(identity.publicKey);
    } else key = createPublicKey({ key: raw, type: 'spki', format: 'der' });
    if ((identity.algorithm === 'ed25519' && key.asymmetricKeyType !== 'ed25519')
      || (identity.algorithm === 'ecdsa-p256-sha256' && key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
      || (identity.algorithm === 'rsa-pss-sha256' && !['rsa', 'rsa-pss'].includes(key.asymmetricKeyType ?? ''))) throw new Error('Public key algorithm mismatch');
    const authority = publicKeyAuthority(identity.publicKey);
    if (authorities.has(authority)) throw new Error('Duplicate cryptographic authority');
    authorities.add(authority);
  }
  const roles = new Map(signed.delegations.map(entry => [entry.id, entry]));
  if (roles.size !== signed.delegations.length || roles.has('root')) throw new Error('Duplicate or reserved delegation');
  for (const role of [signed.root, ...signed.delegations]) {
    const groups = new Set(role.keyIds.map(id => {
      const identity = ids.get(id);
      if (!identity || (role === signed.root && identity.kind !== 'public-key')) throw new Error('Unknown or unsupported root member');
      return normalizeCustodianLabel(identity.independenceGroup);
    }));
    if (groups.size < role.threshold) throw new Error('Insufficient distinct custodian groups');
  }
  for (const role of signed.delegations) {
    const seen = new Set([role.id]);
    let cursor = role;
    while (cursor.parent !== 'root') {
      const parent = roles.get(cursor.parent);
      if (!parent || seen.has(parent.id)) throw new Error('Invalid delegation parent graph');
      seen.add(parent.id); cursor = parent;
    }
    const parent = role.parent === 'root' ? signed.root : roles.get(role.parent)!;
    if (!scopeContains(parent.scope, role.scope) || (role.authorizationScope && (!parent.authorizationScope
      || !authorizationScopeContains(parent.authorizationScope, role.authorizationScope)))) throw new Error('Delegation exceeds ceiling; author a separate change-root-ceiling first');
    if (role.notBefore && role.expiresAt && utcDate(role.notBefore) >= utcDate(role.expiresAt)
      || role.expiresAt && utcDate(role.expiresAt) > utcDate(signed.expiresAt)) throw new Error('Delegation exceeds root validity');
    if (role.authorizationScope && (role.authorizationScope.resources.some(resource => resource.startsWith('role:'))
      || role.authorizationScope.categories.some(category => category.startsWith('role.')))) {
      const resource = role.authorizationScope.resources.find(resource => resource.startsWith('role:')) ?? '';
      if (!exactRoleResource(role.authorizationScope, resource)) throw new Error('Invalid exact-role delegation');
    }
  }
}

export function parseDraft(bytes: Uint8Array): TrustDraft {
  const draft = parsePublicJson(bytes) as TrustDraft;
  if (!isRecord(draft) || draft.mediaType !== DRAFT_TYPE || draft.schemaVersion !== 'aiwg.artifact-trust-draft.v1'
    || Object.keys(draft).some(key => !['mediaType', 'schemaVersion', 'signed', 'base', 'roleInputs', 'hostKeyId', 'signatures'].includes(key))
    || !Array.isArray(draft.roleInputs) || !Array.isArray(draft.signatures) || draft.signatures.length > 256
    || !(draft.hostKeyId === null || /^sha256:[a-f0-9]{64}$/.test(draft.hostKeyId))) throw new Error('Invalid closed trust draft');
  if (draft.base !== null && (!isRecord(draft.base) || Object.keys(draft.base).sort().join(',') !== 'rootSha256,rootVersion'
    || !Number.isSafeInteger(draft.base.rootVersion) || !/^[a-f0-9]{64}$/.test(draft.base.rootSha256))) throw new Error('Invalid draft base');
  for (const input of draft.roleInputs) {
    if (!isRecord(input) || Object.keys(input).sort().join(',') !== 'agent,delegationRef,environment,repo,roleFile,roleSha256'
      || Object.values(input).some(value => typeof value !== 'string' || !value)) throw new Error('Invalid role display metadata');
  }
  validateAuthoringBody(draft.signed);
  return draft;
}

export function validateNextBody(current: ArtifactTrustRoot, next: ArtifactTrustRootSigned): void {
  validateAuthoringBody(next);
  if (next.version !== current.signed.version + 1 || utcDate(next.issuedAt) < utcDate(current.signed.issuedAt)) throw new Error('Expected monotonic N+1 transition');
  for (const identity of current.signed.identities) {
    if (canonicalJson(next.identities.find(item => item.id === identity.id)) !== canonicalJson(identity)) throw new Error('Identity history must remain immutable');
  }
  if (current.signed.revocations.some((entry, index) => canonicalJson(entry) !== canonicalJson(next.revocations[index]))) throw new Error('Revocation history must remain append-only');
}

export function signatureProgress(root: ArtifactTrustRoot, current?: ArtifactTrustRoot): HostSignatureProgress {
  const payload = trustRootSigningBytes(root), accepted = new Set<string>();
  const all = [...root.signed.identities, ...current?.signed.identities ?? []];
  for (const record of root.signatures) {
    if (!record.identityId || accepted.has(record.identityId) || Object.keys(record).some(key => !['identityId', 'sig'].includes(key))) throw new Error('Duplicate or unidentified authoring signature');
    const identity = all.find(item => item.id === record.identityId);
    if (!identity || identity.kind !== 'public-key' || !new Set([...root.signed.root.keyIds, ...current?.signed.root.keyIds ?? []]).has(identity.id)) throw new Error('Unknown root signer');
    const sig = decodeBase64(record.sig, 'signature');
    validateSignatureEncoding(identity, sig, identity.algorithm === 'ed25519' ? 'ed25519-raw' : 'p256-der');
    if (!verifyBytes(identity.algorithm, identity.publicKey, payload, sig)) throw new Error("The signature doesn't match these bytes. Sign the payload itself, without a trailing newline; check --signature-encoding.");
    accepted.add(identity.id);
  }
  const quorum = (source: ArtifactTrustRoot) => {
    const validIdentityIds = source.signed.root.keyIds.filter(id => accepted.has(id));
    const normalizedGroups = [...new Set(validIdentityIds.map(id => normalizeCustodianLabel(source.signed.identities.find(item => item.id === id)!.independenceGroup)))];
    return { threshold: source.signed.root.threshold, validIdentityIds, normalizedGroups, satisfied: normalizedGroups.length >= source.signed.root.threshold };
  };
  const required = root.signed.root.keyIds.filter(id => !current?.signed.root.keyIds.includes(id));
  return { oldQuorum: current ? quorum(current) : null, newQuorum: quorum(root), missingPossession: required.filter(id => !accepted.has(id)) };
}
export function inspectionProgress(root: ArtifactTrustRoot, current?: ArtifactTrustRoot): HostSignatureProgress {
  const quorum = (source: ArtifactTrustRoot) => {
    const verified = verifyThresholdSignatures(trustRootSigningBytes(root), root.signatures,
      source.signed.root.keyIds, source.signed.root.threshold, source.signed.identities);
    const normalizedGroups = [...new Set(verified.identityIds.map(id => normalizeCustodianLabel(source.signed.identities.find(entry => entry.id === id)!.independenceGroup)))];
    return { threshold: source.signed.root.threshold, validIdentityIds: verified.identityIds, normalizedGroups,
      satisfied: normalizedGroups.length >= source.signed.root.threshold };
  };
  const next = quorum(root);
  const required = current ? root.signed.root.keyIds.filter(id => !current.signed.root.keyIds.includes(id))
    : root.signed.version === 1 ? root.signed.root.keyIds : [];
  return { oldQuorum: current ? quorum(current) : null, newQuorum: next,
    missingPossession: required.filter(id => !next.validIdentityIds.includes(id)) };
}
export function validateSignatureEncoding(identity: PublicKeyTrustIdentity, sig: Buffer, encoding: string): void {
  if (identity.algorithm === 'ed25519') {
    if (encoding !== 'ed25519-raw' || sig.length !== 64) throw new Error('Expected exactly 64 Ed25519 signature bytes');
    return;
  }
  if (identity.algorithm !== 'ecdsa-p256-sha256' || encoding !== 'p256-der') throw new Error('Unsupported detached signature encoding');
  if (sig.length > 72 || sig[0] !== 0x30 || sig[1] !== sig.length - 2) throw new Error('Expected minimal P-256 DER; raw/P1363 is unsupported');
  let offset = 2;
  const order = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  for (let i = 0; i < 2; i++) {
    if (sig[offset++] !== 2) throw new Error('Invalid P-256 DER integer');
    const length = sig[offset++], integer = sig.subarray(offset, offset + length);
    if (!length || length > 33 || integer.length !== length || integer[0] & 0x80 || length > 1 && integer[0] === 0 && !(integer[1] & 0x80)) throw new Error('Nonminimal P-256 DER integer');
    const value = BigInt(`0x${integer.toString('hex')}`);
    if (value < 1n || value >= order) throw new Error('P-256 scalar out of range');
    offset += length;
  }
  if (offset !== sig.length) throw new Error('Trailing P-256 signature bytes');
}
export const payloadDigest = (root: ArtifactTrustRoot) => `sha256:${sha256(trustRootSigningBytes(root))}`;
export const keyId = (identity: PublicKeyTrustIdentity) => `sha256:${publicKeyFingerprint(identity.publicKey)}`;
