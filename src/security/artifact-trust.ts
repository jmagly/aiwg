import {
  constants as cryptoConstants,
  createHash,
  createPublicKey,
  verify as verifySignature,
  type KeyObject,
} from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertIsoDate, assertKeys, validateTrustRoot } from './artifact-trust-validation.js';
import type { ArtifactDelegation, ArtifactRevocation, ArtifactScope, ArtifactTrustIdentity, ArtifactTrustRoot, ArtifactTrustRootSignature, ArtifactTrustState, PublicKeyTrustIdentity, RootBootstrapResult, RootTransitionResult, SignatureAlgorithm, ThresholdVerification } from './artifact-trust-types.js';
export type * from './artifact-trust-types.js';
export { validateTrustRoot } from './artifact-trust-validation.js';

export const ARTIFACT_TRUST_ROOT_MEDIA_TYPE = 'application/vnd.aiwg.artifact-trust-root.v1+json';
export const ARTIFACT_TRUST_ROOT_SCHEMA_VERSION = 'aiwg.artifact-trust-root.v1';
export const ARTIFACT_TRUST_STATE_SCHEMA_VERSION = 'aiwg.artifact-trust-state.v1';
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

// Keep canonical JSON's predicate in this module, whose bytes pin D29 generation.
export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function patternMatches(pattern: string, value: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('*')) return value.startsWith(pattern.slice(0, -1));
  return pattern === value;
}

function patternContains(parent: string, child: string): boolean {
  if (parent === '*') return true;
  if (!parent.endsWith('*')) return parent === child;
  const prefix = parent.slice(0, -1);
  return child.startsWith(prefix);
}

export function dimensionContains(parent: string[], child: string[]): boolean {
  return child.every(childPattern => parent.some(parentPattern => patternContains(parentPattern, childPattern)));
}

export function scopeContains(parent: ArtifactScope, child: ArtifactScope): boolean {
  return dimensionContains(parent.assetTypes, child.assetTypes)
    && dimensionContains(parent.namespaces, child.namespaces)
    && dimensionContains(parent.channels, child.channels);
}

export function scopeMatches(
  scope: ArtifactScope,
  input: { assetType: string; namespace: string; channel: string },
): boolean {
  return scope.assetTypes.some(pattern => patternMatches(pattern, input.assetType))
    && scope.namespaces.some(pattern => patternMatches(pattern, input.namespace))
    && scope.channels.some(pattern => patternMatches(pattern, input.channel));
}

/** RFC 8785-compatible for JSON values accepted by AIWG metadata schemas. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Canonical JSON does not permit non-finite numbers');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(entry => canonicalJson(entry)).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new Error(`Canonical JSON cannot encode ${typeof value}`);
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function dssePae(payloadType: string, payload: Uint8Array): Buffer {
  const type = Buffer.from(payloadType, 'utf8');
  const body = Buffer.from(payload);
  return Buffer.concat([
    Buffer.from(`DSSEv1 ${type.length} `, 'utf8'),
    type,
    Buffer.from(` ${body.length} `, 'utf8'),
    body,
  ]);
}

export function decodeBase64(value: string, label: string): Buffer {
  if (BASE64_PATTERN.test(value)) {
    const decoded = Buffer.from(value, 'base64');
    if (decoded.toString('base64') !== value) throw new Error(`${label} is not canonical standard base64`);
    return decoded;
  }
  if (!BASE64URL_PATTERN.test(value)) throw new Error(`${label} must use valid standard or URL-safe base64`);
  const unpadded = value.replace(/=+$/, '');
  if (unpadded.length % 4 === 1) throw new Error(`${label} has an invalid base64 length`);
  const requiredPadding = (4 - (unpadded.length % 4)) % 4;
  const suppliedPadding = value.length - unpadded.length;
  if (suppliedPadding !== 0 && suppliedPadding !== requiredPadding) throw new Error(`${label} has invalid base64 padding`);
  const decoded = Buffer.from(unpadded, 'base64url');
  if (decoded.toString('base64url') !== unpadded) throw new Error(`${label} is not canonical URL-safe base64`);
  return decoded;
}

export function publicKeyObject(publicKey: string): KeyObject {
  if (publicKey.includes('-----BEGIN')) return createPublicKey(publicKey);
  return createPublicKey({ key: decodeBase64(publicKey, 'publicKey'), format: 'der', type: 'spki' });
}

export function publicKeyFingerprint(publicKey: string): string {
  const key = publicKeyObject(publicKey);
  const der = key.export({ format: 'der', type: 'spki' });
  return sha256(der);
}

export function verifyBytes(
  algorithm: SignatureAlgorithm,
  publicKey: string,
  payload: Uint8Array,
  signature: Uint8Array,
): boolean {
  const key = publicKeyObject(publicKey);
  if (algorithm === 'ed25519') return verifySignature(null, payload, key, signature);
  if (algorithm === 'ecdsa-p256-sha256') return verifySignature('sha256', payload, key, signature);
  return verifySignature('sha256', payload, {
    key,
    padding: cryptoConstants.RSA_PKCS1_PSS_PADDING,
    saltLength: cryptoConstants.RSA_PSS_SALTLEN_DIGEST,
  }, signature);
}

export function parseTrustRoot(bytes: Uint8Array): ArtifactTrustRoot {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch (error) {
    throw new Error(`trust root is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  validateTrustRoot(value as ArtifactTrustRoot);
  return value as ArtifactTrustRoot;
}

export function trustRootSigningBytes(root: ArtifactTrustRoot): Buffer {
  return Buffer.from(canonicalJson(root.signed), 'utf8');
}

export function verifyThresholdSignatures(
  payload: Uint8Array,
  signatures: ArtifactTrustRootSignature[],
  allowedIdentityIds: string[],
  threshold: number,
  identities: ArtifactTrustIdentity[],
): ThresholdVerification {
  const allowed = identities.filter((identity): identity is PublicKeyTrustIdentity => (
    allowedIdentityIds.includes(identity.id) && identity.kind === 'public-key'
  ));
  const acceptedIds = new Set<string>();
  const acceptedGroups = new Set<string>();
  for (const signatureRecord of signatures) {
    let signature: Buffer;
    try {
      signature = decodeBase64(signatureRecord.sig, 'signature');
    } catch {
      continue;
    }
    const hinted = signatureRecord.identityId
      ? allowed.filter(identity => identity.id === signatureRecord.identityId)
      : [];
    const candidates = [...hinted, ...allowed.filter(identity => !hinted.includes(identity))];
    for (const identity of candidates) {
      if (acceptedIds.has(identity.id)) continue;
      try {
        if (!verifyBytes(identity.algorithm, identity.publicKey, payload, signature)) continue;
      } catch {
        continue;
      }
      acceptedIds.add(identity.id);
      acceptedGroups.add(identity.independenceGroup);
      break;
    }
  }
  return {
    identityIds: [...acceptedIds].sort(),
    independenceGroups: [...acceptedGroups].sort(),
    threshold,
    satisfied: acceptedGroups.size >= threshold,
  };
}

export function createInitialTrustState(root: ArtifactTrustRoot, rootSha256: string, now: string): ArtifactTrustState {
  return {
    schemaVersion: ARTIFACT_TRUST_STATE_SCHEMA_VERSION,
    rootVersion: root.signed.version,
    rootSha256,
    trustedTime: now,
    channels: {},
  };
}

export function bootstrapTrustRoot(
  rootBytes: Uint8Array,
  expectedSha256: string,
  now = new Date().toISOString(),
): RootBootstrapResult {
  if (!SHA256_PATTERN.test(expectedSha256)) throw new Error('bootstrap fingerprint must be lowercase SHA-256');
  const rootSha256 = sha256(rootBytes);
  if (rootSha256 !== expectedSha256) throw new Error('bootstrap fingerprint does not match the exact trust-root bytes');
  const root = parseTrustRoot(rootBytes);
  const nowMs = assertIsoDate(now, 'bootstrap time');
  if (nowMs < assertIsoDate(root.signed.issuedAt, 'root.issuedAt') || nowMs > assertIsoDate(root.signed.expiresAt, 'root.expiresAt')) {
    throw new Error('initial trust root is outside its validity window');
  }
  const threshold = verifyThresholdSignatures(
    trustRootSigningBytes(root),
    root.signatures,
    root.signed.root.keyIds,
    root.signed.root.threshold,
    root.signed.identities,
  );
  if (!threshold.satisfied) throw new Error('initial trust root does not satisfy its independent signature threshold');
  return {
    root,
    rootSha256,
    authorizedIdentities: threshold.identityIds,
    state: createInitialTrustState(root, rootSha256, now),
  };
}

export function validateTrustState(state: ArtifactTrustState): void {
  if (!isRecord(state) || state.schemaVersion !== ARTIFACT_TRUST_STATE_SCHEMA_VERSION) {
    throw new Error('unsupported trust-state schema version');
  }
  assertKeys(state, ['schemaVersion', 'rootVersion', 'rootSha256', 'trustedTime', 'channels'], 'trust state');
  if (!Number.isInteger(state.rootVersion) || state.rootVersion < 1) throw new Error('trust-state rootVersion must be positive');
  if (!SHA256_PATTERN.test(state.rootSha256)) throw new Error('trust-state rootSha256 is invalid');
  assertIsoDate(state.trustedTime, 'trust-state trustedTime');
  if (!isRecord(state.channels)) throw new Error('trust-state channels must be an object');
  for (const [key, channel] of Object.entries(state.channels)) {
    if (!isRecord(channel) || !channel.namespace || !channel.channel || !channel.version) throw new Error(`trust-state channel '${key}' is incomplete`);
    assertKeys(channel, ['namespace', 'channel', 'subject', 'assetType', 'sequence', 'artifactSha256', 'version', 'verifiedAt'], `trust-state channel '${key}'`);
    if ((channel.subject === undefined) !== (channel.assetType === undefined)) throw new Error(`trust-state channel '${key}' subject and assetType must appear together`);
    if (channel.subject !== undefined && (typeof channel.subject !== 'string' || !channel.subject || typeof channel.assetType !== 'string' || !channel.assetType)) {
      throw new Error(`trust-state channel '${key}' subject scope is invalid`);
    }
    if (key !== channelStateKey(String(channel.namespace), String(channel.channel), channel.subject === undefined ? undefined : {
      assetType: String(channel.assetType),
      subject: String(channel.subject),
    })) throw new Error(`trust-state channel '${key}' key does not match its scope`);
    if (!Number.isInteger(channel.sequence) || channel.sequence < 1) throw new Error(`trust-state channel '${key}' sequence is invalid`);
    if (!SHA256_PATTERN.test(channel.artifactSha256)) throw new Error(`trust-state channel '${key}' digest is invalid`);
    assertIsoDate(channel.verifiedAt, `trust-state channel '${key}' verifiedAt`);
  }
}

export function parseTrustState(bytes: Uint8Array): ArtifactTrustState {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch (error) {
    throw new Error(`trust state is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  validateTrustState(value as ArtifactTrustState);
  return value as ArtifactTrustState;
}

export function readTrustState(file: string): ArtifactTrustState {
  return parseTrustState(readFileSync(file));
}

export function writeTrustState(file: string, state: ArtifactTrustState): void {
  validateTrustState(state);
  const directory = path.dirname(file);
  mkdirSync(directory, { recursive: true });
  const temporary = path.join(directory, `.${path.basename(file)}.${process.pid}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

export function verifyRootTransition(
  currentBytes: Uint8Array,
  nextBytes: Uint8Array,
  state: ArtifactTrustState,
  now = new Date().toISOString(),
): RootTransitionResult {
  const current = parseTrustRoot(currentBytes);
  validateTrustState(state);
  const currentSha256 = sha256(currentBytes);
  if (state.rootVersion !== current.signed.version) throw new Error('persisted root version does not match the current root');
  if (state.rootSha256 !== currentSha256) throw new Error('persisted root digest does not match the exact current root bytes');
  const next = parseTrustRoot(nextBytes);
  if (next.signed.version !== current.signed.version + 1) {
    throw new Error('root update must be exactly the next version; rollback and fast-forward are rejected');
  }
  const nowMs = assertIsoDate(now, 'root update time');
  if (nowMs < Date.parse(state.trustedTime)) throw new Error('root update time predates persisted trusted time');
  if (nowMs > assertIsoDate(current.signed.expiresAt, 'current root expiry')) throw new Error('current root is expired');
  if (nowMs < assertIsoDate(next.signed.issuedAt, 'next root issuance') || nowMs > assertIsoDate(next.signed.expiresAt, 'next root expiry')) {
    throw new Error('next root is outside its validity window');
  }
  if (Date.parse(next.signed.issuedAt) < Date.parse(current.signed.issuedAt)) throw new Error('next root issuance cannot predate the current root');
  const payload = trustRootSigningBytes(next);
  const oldThreshold = verifyThresholdSignatures(
    payload,
    next.signatures,
    current.signed.root.keyIds,
    current.signed.root.threshold,
    current.signed.identities,
  );
  const newThreshold = verifyThresholdSignatures(
    payload,
    next.signatures,
    next.signed.root.keyIds,
    next.signed.root.threshold,
    next.signed.identities,
  );
  if (!oldThreshold.satisfied || !newThreshold.satisfied) {
    throw new Error('root update must satisfy both old and new independent signature thresholds');
  }
  const rootSha256 = sha256(nextBytes);
  return {
    rootSha256,
    oldAuthorizedIdentities: oldThreshold.identityIds,
    newAuthorizedIdentities: newThreshold.identityIds,
    state: {
      ...state,
      rootVersion: next.signed.version,
      rootSha256,
      trustedTime: new Date(Math.max(Date.parse(state.trustedTime), nowMs)).toISOString(),
    },
  };
}

export function channelStateKey(
  namespace: string,
  channel: string,
  member?: { assetType: string; subject: string },
): string {
  const base = `${encodeURIComponent(namespace)}::${encodeURIComponent(channel)}`;
  return member
    ? `${base}::${encodeURIComponent(member.assetType)}::${encodeURIComponent(member.subject)}`
    : base;
}

export function selectDelegations(
  root: ArtifactTrustRoot,
  input: { assetType: string; namespace: string; channel: string; now: string },
): ArtifactDelegation[] {
  const nowMs = assertIsoDate(input.now, 'verification time');
  return root.signed.delegations.filter(delegation => {
    if (!scopeMatches(delegation.scope, input)) return false;
    if (delegation.notBefore && nowMs < Date.parse(delegation.notBefore)) return false;
    if (delegation.expiresAt && nowMs > Date.parse(delegation.expiresAt)) return false;
    return true;
  });
}

export function isIdentityRevoked(
  root: ArtifactTrustRoot,
  identityId: string,
  input: { assetType: string; namespace: string; channel: string; issuedAt: string; now: string },
): ArtifactRevocation | undefined {
  const issuedAt = assertIsoDate(input.issuedAt, 'artifact issuedAt');
  const now = assertIsoDate(input.now, 'verification time');
  return root.signed.revocations.find(revocation => {
    if (revocation.identityId !== identityId || !scopeMatches(revocation.scope, input)) return false;
    const effectiveAt = Date.parse(revocation.effectiveAt);
    const from = Date.parse(revocation.compromisedFrom ?? revocation.effectiveAt);
    const until = revocation.compromisedUntil ? Date.parse(revocation.compromisedUntil) : Number.POSITIVE_INFINITY;
    return now >= effectiveAt || (issuedAt >= from && issuedAt <= until);
  });
}
