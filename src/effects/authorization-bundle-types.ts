// Public bundle shape. Cryptographic and temporal constraints are checked by the verifier.
import type { ArtifactTrustRoot } from '../security/artifact-trust.js';
import type { CheckpointInclusion } from './checkpoint-inclusion.js';
import type { EffectCheckpoint, EffectKeyring } from './types.js';

export interface AuthorizationBundle {
  schemaVersion: 'aiwg.authorization-bundle.v1' | 'aiwg.authorization-bundle.v2';
  rootVersion: number;
  /** Includes signed delegations through root and the signed key revocations. */
  trustRoot: ArtifactTrustRoot;
  keyring: EffectKeyring;
  checkpoint: EffectCheckpoint;
  inclusion: CheckpointInclusion;
  grantRecordHash: string;
  /** Exact receipt bytes, bound to a checkpointed file.digest intent. */
  receipt?: { bytes: string; recordHash: string };
}
