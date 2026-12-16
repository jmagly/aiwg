// Structural validation for the existing signed artifact trust root.
import {
  ARTIFACT_TRUST_ROOT_MEDIA_TYPE, ARTIFACT_TRUST_ROOT_SCHEMA_VERSION,
  publicKeyObject, publicKeyFingerprint, scopeContains, isRecord, sha256,
  type ArtifactScope, type ArtifactTrustRoot, type ArtifactTrustRole, type ArtifactTrustIdentity, type ArtifactDelegation,
} from './artifact-trust.js';
import { assertAuthorizationScope, authorizationScopeContains, normalizeCustodianLabel, assertCanonicalCustodianLabels } from './authorization-scope.js';
import { isEffectSchemaValid } from '../effects/schema.js';

/**
 * Identify the key itself, whatever form its file uses. The same key can have
 * several valid SPKI encodings (compressed or uncompressed EC points, RSA or
 * RSA-PSS identifiers), so `publicKeyFingerprint` alone cannot prove two keys differ.
 */
export function publicKeyAuthority(publicKey: string): string {
  const key = publicKeyObject(publicKey);
  if (key.asymmetricKeyType === 'ec') {
    const { crv, x, y } = key.export({ format: 'jwk' });
    return `ec:${crv}:${x}:${y}`;
  }
  const spki = key.export({ format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'rsa' && key.asymmetricKeyType !== 'rsa-pss') return `spki:${sha256(spki)}`;
  // SubjectPublicKeyInfo is SEQUENCE { algorithm, BIT STRING }; only the algorithm differs between RSA forms.
  const contents = (offset: number): { start: number; end: number } => {
    const first = spki[offset + 1];
    const size = first < 0x80 ? 0 : first & 0x7f;
    const start = offset + 2 + size;
    return { start, end: start + (size ? spki.readUIntBE(offset + 2, size) : first) };
  };
  const algorithm = contents(contents(0).start);
  const bits = contents(algorithm.end);
  return `rsa:${sha256(spki.subarray(bits.start, bits.end))}`;
}

export function assertKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(value).filter(key => !allowed.includes(key));
  if (unknown.length > 0) throw new Error(`${label} contains unknown field '${unknown[0]}'`);
}

export function assertIsoDate(value: string, label: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label} must be an RFC 3339 date-time`);
  return parsed;
}

function assertUniqueStrings(values: string[], label: string): void {
  if (!Array.isArray(values) || values.length === 0 || values.some(value => typeof value !== 'string' || value.length === 0)) {
    throw new Error(`${label} must contain at least one non-empty string`);
  }
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates`);
}

function assertScope(scope: ArtifactScope, label: string): void {
  if (!isRecord(scope)) throw new Error(`${label} must be an object`);
  assertKeys(scope, ['assetTypes', 'namespaces', 'channels'], label);
  assertUniqueStrings(scope.assetTypes, `${label}.assetTypes`);
  assertUniqueStrings(scope.namespaces, `${label}.namespaces`);
  assertUniqueStrings(scope.channels, `${label}.channels`);
}

function validateRole(
  role: ArtifactTrustRole,
  label: string,
  identities: Map<string, ArtifactTrustIdentity>,
  requirePublicKeys: boolean,
): void {
  if (!isRecord(role)) throw new Error(`${label} must be an object`);
  assertKeys(role, label.startsWith('delegation')
    ? ['id', 'parent', 'keyIds', 'threshold', 'scope', 'notBefore', 'expiresAt', 'authorizationScope']
    : ['keyIds', 'threshold', 'scope', 'authorizationScope'], label);
  assertUniqueStrings(role.keyIds, `${label}.keyIds`);
  if (!Number.isInteger(role.threshold) || role.threshold < 1) throw new Error(`${label}.threshold must be a positive integer`);
  if (role.authorizationScope !== undefined) assertAuthorizationScope(role.authorizationScope);
  assertScope(role.scope, `${label}.scope`);
  const groups = new Set<string>();
  for (const id of role.keyIds) {
    const identity = identities.get(id);
    if (!identity) throw new Error(`${label} references unknown identity '${id}'`);
    if (requirePublicKeys && identity.kind !== 'public-key') throw new Error(`${label} root identities must use public keys`);
    groups.add(normalizeCustodianLabel(identity.independenceGroup));
  }
  if (role.threshold > groups.size) {
    throw new Error(`${label}.threshold exceeds the number of independent identities`);
  }
}

export function validateTrustRoot(root: ArtifactTrustRoot): void {
  if (!isRecord(root)) throw new Error('trust root must be an object');
  assertKeys(root, ['mediaType', 'signed', 'signatures'], 'trust root');
  if (root.mediaType !== ARTIFACT_TRUST_ROOT_MEDIA_TYPE) throw new Error('unsupported trust-root media type');
  if (!isRecord(root.signed)) throw new Error('trust root signed payload must be an object');
  assertKeys(root.signed, ['schemaVersion', 'version', 'issuedAt', 'expiresAt', 'identities', 'sigstoreProfiles', 'root', 'delegations', 'revocations', 'policy'], 'trust root signed payload');
  if (root.signed.schemaVersion !== ARTIFACT_TRUST_ROOT_SCHEMA_VERSION) throw new Error('unsupported trust-root schema version');
  if (!Number.isInteger(root.signed.version) || root.signed.version < 1) throw new Error('root version must be a positive integer');
  const issuedAt = assertIsoDate(root.signed.issuedAt, 'root.issuedAt');
  const expiresAt = assertIsoDate(root.signed.expiresAt, 'root.expiresAt');
  if (expiresAt <= issuedAt) throw new Error('root expiry must be after issuance');
  if (!Array.isArray(root.signed.identities) || root.signed.identities.length === 0) throw new Error('root identities must not be empty');
  if (root.signed.identities.some(identity => typeof identity?.independenceGroup !== 'string')) {
    throw new Error('each identity requires independenceGroup');
  }
  assertCanonicalCustodianLabels(root.signed.identities.map(identity => identity.independenceGroup));
  const identities = new Map<string, ArtifactTrustIdentity>();
  const authorities = new Map<string, string>();
  for (const identity of root.signed.identities) {
    if (!isRecord(identity) || typeof identity.id !== 'string' || !identity.id) throw new Error('identity.id is required');
    if (identities.has(identity.id)) throw new Error(`duplicate identity '${identity.id}'`);
    if (typeof identity.independenceGroup !== 'string' || !identity.independenceGroup) {
      throw new Error(`identity '${identity.id}' requires independenceGroup`);
    }
    if (identity.kind === 'public-key') {
      assertKeys(identity, ['id', 'independenceGroup', 'kind', 'algorithm', 'publicKey'], `identity '${identity.id}'`);
      if (!['ed25519', 'ecdsa-p256-sha256', 'rsa-pss-sha256'].includes(identity.algorithm)) {
        throw new Error(`identity '${identity.id}' has unsupported algorithm`);
      }
      publicKeyObject(identity.publicKey);
      const authority = `public-key:${publicKeyAuthority(identity.publicKey)}`;
      if (authorities.has(authority)) throw new Error(`identity '${identity.id}' duplicates cryptographic authority '${authorities.get(authority)}'`);
      authorities.set(authority, identity.id);
    } else if (identity.kind === 'sigstore') {
      assertKeys(identity, ['id', 'independenceGroup', 'kind', 'profile', 'subjectAlternativeName', 'issuer'], `identity '${identity.id}'`);
      if (!identity.profile || !identity.subjectAlternativeName) throw new Error(`Sigstore identity '${identity.id}' is incomplete`);
      try {
        new RegExp(identity.subjectAlternativeName, 'u');
      } catch (error) {
        throw new Error(`Sigstore identity '${identity.id}' has invalid subjectAlternativeName: ${String(error)}`);
      }
      const authority = `sigstore:${identity.profile}:${identity.issuer ?? ''}:${identity.subjectAlternativeName}`;
      if (authorities.has(authority)) throw new Error(`identity '${identity.id}' duplicates cryptographic authority '${authorities.get(authority)}'`);
      authorities.set(authority, identity.id);
    } else {
      throw new Error(`identity '${identity.id}' has unsupported kind`);
    }
    identities.set(identity.id, identity as ArtifactTrustIdentity);
  }

  if (!Array.isArray(root.signed.sigstoreProfiles)) throw new Error('sigstoreProfiles must be an array');
  const profiles = new Set<string>();
  for (const profile of root.signed.sigstoreProfiles) {
    if (!isRecord(profile) || typeof profile.id !== 'string' || !profile.id) throw new Error('Sigstore profile id is required');
    assertKeys(profile, ['id', 'trustedRoot', 'tlogThreshold', 'ctlogThreshold', 'timestampThreshold'], `Sigstore profile '${profile.id}'`);
    if (profiles.has(profile.id)) throw new Error(`duplicate Sigstore profile '${profile.id}'`);
    if (!isRecord(profile.trustedRoot)) throw new Error(`Sigstore profile '${profile.id}' requires trustedRoot`);
    for (const field of ['tlogThreshold', 'ctlogThreshold', 'timestampThreshold'] as const) {
      if (!Number.isInteger(profile[field]) || profile[field] < 0) throw new Error(`Sigstore profile '${profile.id}' ${field} must be non-negative`);
    }
    profiles.add(profile.id);
  }
  for (const identity of identities.values()) {
    if (identity.kind === 'sigstore' && !profiles.has(identity.profile)) {
      throw new Error(`Sigstore identity '${identity.id}' references unknown profile '${identity.profile}'`);
    }
  }

  validateRole(root.signed.root, 'root role', identities, true);
  if (!Array.isArray(root.signed.delegations)) throw new Error('delegations must be an array');
  const delegations = new Map<string, ArtifactDelegation>();
  for (const delegation of root.signed.delegations) {
    if (!isRecord(delegation) || typeof delegation.id !== 'string' || !delegation.id) throw new Error('delegation.id is required');
    if (delegations.has(delegation.id) || delegation.id === 'root') throw new Error(`duplicate or reserved delegation '${delegation.id}'`);
    validateRole(delegation, `delegation '${delegation.id}'`, identities, false);
    if (delegation.notBefore) assertIsoDate(delegation.notBefore, `delegation '${delegation.id}'.notBefore`);
    if (delegation.expiresAt) assertIsoDate(delegation.expiresAt, `delegation '${delegation.id}'.expiresAt`);
    if (delegation.notBefore && delegation.expiresAt && Date.parse(delegation.expiresAt) <= Date.parse(delegation.notBefore)) {
      throw new Error(`delegation '${delegation.id}' validity window must be ordered`);
    }
    delegations.set(delegation.id, delegation as ArtifactDelegation);
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const verifyParent = (delegation: ArtifactDelegation): void => {
    if (visited.has(delegation.id)) return;
    if (visiting.has(delegation.id)) throw new Error(`delegation cycle at '${delegation.id}'`);
    visiting.add(delegation.id);
    const parent = delegation.parent === 'root' ? root.signed.root : delegations.get(delegation.parent);
    if (!parent) throw new Error(`delegation '${delegation.id}' references unknown parent '${delegation.parent}'`);
    if (delegation.parent !== 'root') verifyParent(parent as ArtifactDelegation);
    if (!scopeContains(parent.scope, delegation.scope)) throw new Error(`delegation '${delegation.id}' expands parent scope`);
    if (delegation.authorizationScope && (!parent.authorizationScope
      || !authorizationScopeContains(parent.authorizationScope, delegation.authorizationScope))) {
      throw new Error(`delegation '${delegation.id}' expands parent authorization scope`);
    }
    if (delegation.parent !== 'root') {
      const parentDelegation = parent as ArtifactDelegation;
      if (parentDelegation.notBefore && (!delegation.notBefore || Date.parse(delegation.notBefore) < Date.parse(parentDelegation.notBefore))) {
        throw new Error(`delegation '${delegation.id}' expands parent validity window`);
      }
      if (parentDelegation.expiresAt && (!delegation.expiresAt || Date.parse(delegation.expiresAt) > Date.parse(parentDelegation.expiresAt))) {
        throw new Error(`delegation '${delegation.id}' expands parent validity window`);
      }
    }
    visiting.delete(delegation.id);
    visited.add(delegation.id);
  };
  for (const delegation of delegations.values()) verifyParent(delegation);

  if (!Array.isArray(root.signed.revocations)) throw new Error('revocations must be an array');
  for (const revocation of root.signed.revocations) {
    if (!isRecord(revocation) || !identities.has(revocation.identityId)) throw new Error('revocation references an unknown identity');
    assertKeys(revocation, ['identityId', 'effectiveAt', 'compromisedFrom', 'compromisedUntil', 'scope', 'reason', 'schemaVersion', 'keyId'], 'revocation');
    if (revocation.keyId !== undefined || revocation.schemaVersion !== undefined) {
      if (!isEffectSchemaValid('keyRevocation', revocation)) throw new Error('invalid effect key revocation');
      const identity = identities.get(revocation.identityId)!;
      if (identity.kind !== 'public-key' || `sha256:${publicKeyFingerprint(identity.publicKey)}` !== revocation.keyId) {
        throw new Error('effect key revocation keyId does not match identity');
      }
    }
    const effectiveAt = assertIsoDate(revocation.effectiveAt, 'revocation.effectiveAt');
    if (revocation.compromisedFrom) assertIsoDate(revocation.compromisedFrom, 'revocation.compromisedFrom');
    if (revocation.compromisedUntil) {
      const until = assertIsoDate(revocation.compromisedUntil, 'revocation.compromisedUntil');
      const from = assertIsoDate(revocation.compromisedFrom ?? revocation.effectiveAt, 'revocation compromise start');
      if (until <= from) throw new Error('revocation compromise interval must be ordered');
    }
    if (!revocation.reason) throw new Error('revocation reason is required');
    assertScope(revocation.scope, 'revocation.scope');
    if (!Number.isFinite(effectiveAt)) throw new Error('revocation effectiveAt is invalid');
  }

  if (!isRecord(root.signed.policy) || !root.signed.policy.name) throw new Error('policy name is required');
  assertKeys(root.signed.policy, ['name', 'requireMaterialDigests', 'maxFreezeSeconds', 'allowPolicyExempt', 'marketplace'], 'policy');
  if (typeof root.signed.policy.requireMaterialDigests !== 'boolean') throw new Error('policy requireMaterialDigests must be boolean');
  if (!Number.isInteger(root.signed.policy.maxFreezeSeconds) || root.signed.policy.maxFreezeSeconds < 0) {
    throw new Error('policy maxFreezeSeconds must be a non-negative integer');
  }
  if (!Array.isArray(root.signed.policy.allowPolicyExempt)) throw new Error('policy allowPolicyExempt must be an array');
  root.signed.policy.allowPolicyExempt.forEach((scope, index) => assertScope(scope, `policy.allowPolicyExempt[${index}]`));
  if (root.signed.policy.marketplace !== undefined) {
    const marketplace = root.signed.policy.marketplace;
    if (!isRecord(marketplace)) throw new Error('policy marketplace must be an object');
    assertKeys(marketplace, ['evidenceMode', 'legacySignatureMigrationGate', 'recursiveDependencies'], 'policy marketplace');
    if (!['marketplace-only', 'dual-required', 'cross-asset-required'].includes(marketplace.evidenceMode)) throw new Error('policy marketplace evidenceMode is invalid');
    if (typeof marketplace.legacySignatureMigrationGate !== 'boolean') throw new Error('policy marketplace legacySignatureMigrationGate must be boolean');
    if (!['if-present', 'required'].includes(marketplace.recursiveDependencies)) throw new Error('policy marketplace recursiveDependencies is invalid');
    if (marketplace.legacySignatureMigrationGate && marketplace.evidenceMode !== 'cross-asset-required') {
      throw new Error('policy marketplace migration gate requires cross-asset-required mode');
    }
  }
  if (!Array.isArray(root.signatures) || root.signatures.length === 0) throw new Error('trust root signatures must not be empty');
  root.signatures.forEach((signature, index) => {
    if (!isRecord(signature)) throw new Error(`trust root signature ${index} must be an object`);
    assertKeys(signature, ['identityId', 'sig'], `trust root signature ${index}`);
    if (typeof signature.sig !== 'string') throw new Error(`trust root signature ${index} requires sig`);
  });
}

