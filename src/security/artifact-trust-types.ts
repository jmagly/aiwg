// Public types for the existing artifact trust-root and lifecycle records.
import type { ARTIFACT_TRUST_ROOT_MEDIA_TYPE, ARTIFACT_TRUST_ROOT_SCHEMA_VERSION, ARTIFACT_TRUST_STATE_SCHEMA_VERSION } from './artifact-trust.js';
import type { AuthorizationDelegationScope } from './authorization-scope.js';

export type SignatureAlgorithm = 'ed25519' | 'ecdsa-p256-sha256' | 'rsa-pss-sha256';
export interface ArtifactScope {
  assetTypes: string[];
  namespaces: string[];
  channels: string[];
}
export interface PublicKeyTrustIdentity {
  id: string;
  independenceGroup: string;
  kind: 'public-key';
  algorithm: SignatureAlgorithm;
  publicKey: string;
}
export interface SigstoreTrustIdentity {
  id: string;
  independenceGroup: string;
  kind: 'sigstore';
  profile: string;
  subjectAlternativeName: string;
  issuer?: string;
}
export type ArtifactTrustIdentity = PublicKeyTrustIdentity | SigstoreTrustIdentity;

export interface SigstoreTrustProfile {
  id: string;
  trustedRoot: Record<string, unknown>;
  tlogThreshold: number;
  ctlogThreshold: number;
  timestampThreshold: number;
}

export interface ArtifactTrustRole {
  keyIds: string[];
  threshold: number;
  scope: ArtifactScope;
  authorizationScope?: AuthorizationDelegationScope;
}

export interface ArtifactDelegation extends ArtifactTrustRole {
  id: string;
  parent: 'root' | string;
  notBefore?: string;
  expiresAt?: string;
}

export interface ArtifactRevocation {
  schemaVersion?: 'aiwg.effect.key-revocation.v1';
  keyId?: string;
  identityId: string;
  effectiveAt: string;
  compromisedFrom?: string;
  compromisedUntil?: string;
  scope: ArtifactScope;
  reason: string;
}

export interface ArtifactTrustPolicySettings {
  name: string;
  requireMaterialDigests: boolean;
  maxFreezeSeconds: number;
  allowPolicyExempt: ArtifactScope[];
  marketplace?: {
    evidenceMode: 'marketplace-only' | 'dual-required' | 'cross-asset-required';
    legacySignatureMigrationGate: boolean;
    recursiveDependencies: 'if-present' | 'required';
  };
}

export interface ArtifactTrustRootSigned {
  schemaVersion: typeof ARTIFACT_TRUST_ROOT_SCHEMA_VERSION;
  version: number;
  issuedAt: string;
  expiresAt: string;
  identities: ArtifactTrustIdentity[];
  sigstoreProfiles: SigstoreTrustProfile[];
  root: ArtifactTrustRole;
  delegations: ArtifactDelegation[];
  revocations: ArtifactRevocation[];
  policy: ArtifactTrustPolicySettings;
}

export interface ArtifactTrustRootSignature {
  identityId?: string;
  sig: string;
}

export interface ArtifactTrustRoot {
  mediaType: typeof ARTIFACT_TRUST_ROOT_MEDIA_TYPE;
  signed: ArtifactTrustRootSigned;
  signatures: ArtifactTrustRootSignature[];
}

export interface TrustedChannelState {
  namespace: string;
  channel: string;
  /** Stable signed subject identity. Absent only in pre-subject-key v1 state. */
  subject?: string;
  /** Signed asset class used with subject to isolate one release member. */
  assetType?: string;
  sequence: number;
  artifactSha256: string;
  version: string;
  verifiedAt: string;
}

export interface ArtifactTrustState {
  schemaVersion: typeof ARTIFACT_TRUST_STATE_SCHEMA_VERSION;
  rootVersion: number;
  rootSha256: string;
  trustedTime: string;
  channels: Record<string, TrustedChannelState>;
}

export interface ThresholdVerification {
  identityIds: string[];
  independenceGroups: string[];
  threshold: number;
  satisfied: boolean;
}

export interface RootBootstrapResult {
  root: ArtifactTrustRoot;
  rootSha256: string;
  authorizedIdentities: string[];
  state: ArtifactTrustState;
}

export interface RootTransitionResult {
  rootSha256: string;
  oldAuthorizedIdentities: string[];
  newAuthorizedIdentities: string[];
  state: ArtifactTrustState;
}

