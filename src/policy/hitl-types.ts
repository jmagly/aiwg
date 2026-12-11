// Defines bounded HITL grants and trusted resolver inputs, separate from RBAC.
export const HITL_CATEGORIES = ['repo.read', 'repo.edit', 'docs.edit', 'test.run', 'testnet.configure'] as const;
export const HITL_ENVIRONMENTS = ['local', 'development', 'test', 'testnet'] as const;
export type HitlImpact = 'low' | 'medium' | 'high';
export type { HitlProfile, HitlSelector, HitlPolicy, HitlTierCeiling, HitlAction, HitlReceipt } from './hitl-schema-types.js';
import type { HitlPolicy, HitlProfile } from './hitl-schema-types.js';
export interface HitlLayer {
  /** Trusted config origin, never issue or model-authored text. Outermost first. */
  source: string;
  policy?: HitlPolicy;
}
export interface HitlContext {
  /** Verified host role projection; task descriptors cannot supply this authority. */
  accessRole?: { role: import('../roles/compile.js').CompiledAccessRole; brief: { allowedPaths: string[]; forbiddenPaths: string[] } };
  now: string;
  layers: HitlLayer[];
  expectedPolicyVersion?: string;
  /** Restrict the selected primary grant for scripted admin consumers. */
  grantId?: string;
  platform?: 'deny' | 'escalate';
  /** Populated only by the host from a direct user instruction, never action-file data. */
  sessionAuthorization?: { source: 'session-user'; profile: HitlProfile };
  /** Verified host snapshot, refreshed from the ledger for every check and consumption. */
  durableAuthorization?: import('./hitl-durable.js').DurableAuthorization;
}
export interface HitlResolution {
  decision: 'auto-authorized' | 'escalate' | 'deny';
  reason: string;
  /** Content digest binds all effective policy layers, including revocations. */
  policyVersion: string;
  matchedProfile: string | null;
  provenance: 'platform' | 'explicit-deny' | 'session-user' | 'durable-user' | 'project-policy' | 'default';
  tier?: 'standard' | 'administrative' | 'break-glass';
  authorizationGrants?: Array<{ grantId: string; effectId: string; recordHash: string }>;
  authorizationGrant?: { grantId: string; effectId: string; recordHash: string };
  nearestGrant?: { grantId: string; fields: string[] };
  /** Earliest expiration of the effective grant, fixed when the receipt is issued. */
  expiresAt?: string;
}
