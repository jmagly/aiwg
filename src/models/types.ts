import type { FlagshipAuthority } from './tiers.js';
/**
 * TypeScript types for Enhanced Model Selection System (Phase 1)
 *
 * @implements @docs/models/supported-models.md
 * @architecture @docs/models/supported-models.md
 */

/**
 * Quality tier for model selection
 */
export type ModelTier = 'economy' | 'standard' | 'premium' | 'flagship' | 'max-quality';

/**
 * Provider-neutral runtime routing tier for escalation policy.
 *
 * 0 = no model call, 1 = default/cheap, 2 = capable work model,
 * 3 = premium/supervised, 4 = user-elected flagship.
 */
export type RuntimeModelTier = 0 | 1 | 2 | 3 | 4;

export interface ModelRouteRequest extends FlagshipAuthority {
  /** Explicit requested tier; max-quality is a compatibility alias for flagship. */
  requestedTier?: ModelTier;
  /** Agent or workflow name for role assignments, overrides and diagnostics. */
  agentName?: string;
  /** Worker role/task guidance from defaults.workerSelection. */
  role?: string;
  task?: string;
  /** Current/default runtime tier; otherwise resolved from worker role guidance. */
  defaultTier?: RuntimeModelTier;
  /** Existing answer, deterministic tool, or cache is sufficient. */
  deterministic?: boolean;
  /** Routine summary/classification/formatting. */
  routine?: boolean;
  /** Multi-step debugging, code changes, architecture, or nuanced analysis. */
  complex?: boolean;
  /** Legal, medical, financial, security, destructive, shared infra, or release-impacting work. */
  highImpact?: boolean;
  /** User or policy explicitly requested a stronger/premium model. */
  requestedPremium?: boolean;
  /** Unattended bot/session policy. */
  unattended?: boolean;
  /** Invocation ceiling override; otherwise resolved from defaults.workerSelection. */
  maxAutoTier?: RuntimeModelTier;
  /** Invocation or project policy has already authorized premium routing. */
  premiumAuthorized?: boolean;
}

export interface ModelRouteDecision {
  tier: RuntimeModelTier;
  modelTier: ModelTier | null;
  requiresConfirmation: boolean;
  summaryRequired: boolean;
  source: 'deterministic' | 'default' | 'complexity' | 'impact' | 'request' | 'policy';
  rationale: string[];
}

/**
 * Task role for model categorization
 */
export type ModelRole = 'reasoning' | 'coding' | 'efficiency';

/**
 * AI provider identifier
 */
export type Provider =
  | 'antigravity'
  | 'claude'
  | 'codex'
  | 'copilot'
  | 'cursor'
  | 'factory'
  | 'grokbot'
  | 'grok-build'
  | 'hermes'
  | 'muse'
  | 'opencode'
  | 'openclaw'
  | 'openhuman'
  | 'omp'
  | 'pi'
  | 'openai'
  | 'warp'
  | 'devin';

export type ModelEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface CanonicalModelPolicy {
  role: ModelRole;
  tier: ModelTier;
  effort?: ModelEffort;
  override?: string;
}

export type ModelCompilationOutcome =
  | 'native'
  | 'compiled'
  | 'inherited'
  | 'global-only'
  | 'informational'
  | 'unsupported';

/**
 * Model capability flags
 */
export interface ModelCapabilities {
  longContext?: boolean;
  reasoning?: boolean;
  codeGeneration?: boolean;
  vision?: boolean;
  toolUse?: boolean;
  fastResponse?: boolean;
}

/**
 * Cost information per 1000 tokens
 */
export interface CostPer1kTokens {
  input: number;
  output: number;
}

/**
 * Model metadata
 */
export interface ModelInfo {
  id: string;
  provider: Provider;
  role: ModelRole;
  aliases: string[];
  capabilities: string[];
  contextWindow: number;
  costPer1kTokens?: CostPer1kTokens;
}

/**
 * Model definition in config
 */
export interface ModelDefinition {
  default: string;
  aliases?: string[];
  capabilities?: string[];
  contextWindow?: number;
  costPer1kTokens?: CostPer1kTokens;
}

/**
 * Role-to-role mapping for tier system
 */
export interface RoleMapping {
  reasoning: ModelRole;
  coding: ModelRole;
  efficiency: ModelRole;
}

/**
 * Tier definition
 */
export interface TierDefinition {
  description: string;
  costMultiplier: number;
  roleMapping: RoleMapping;
}

/**
 * Tier-specific model overrides
 */
export interface TierOverrides {
  [tier: string]: {
    reasoning?: string;
    coding?: string;
    efficiency?: string;
  };
}

/**
 * Provider definition
 */
export interface ProviderDefinition {
  inherits?: Provider;
  _status?: 'STABLE' | 'EXPERIMENTAL' | 'DEPRECATED';
  description?: string;
  models?: {
    reasoning?: ModelDefinition;
    coding?: ModelDefinition;
    efficiency?: ModelDefinition;
  };
  tierOverrides?: TierOverrides;
}

/**
 * Agent role assignment category
 */
export interface AgentRoleAssignment {
  agents: string[];
  defaultRole: ModelRole;
  minimumTier: ModelTier;
  rationale: string;
}

/**
 * Configuration defaults
 */
export interface WorkerModelObservation {
  version: 1;
  recordId: string;
  cliId: string;
  family: string;
  runtimeVersion: string;
  accountScope: string;
  endpointFingerprint: string;
  endpoint?: string;
  checkpoint?: string;
  unavailableReason?: import('./local-endpoint-models.js').LocalUnavailableReason;
  observedAt: string;
  verifiedAt: string;
  releaseDate: string | null;
  releaseDateKind: 'official' | 'reported' | 'unknown';
  visibility: 'listed' | 'hidden' | 'unknown';
  availability: 'accessible' | 'unavailable' | 'unknown';
  lifecycle: 'active' | 'deprecated' | 'retired' | 'unverified';
  sunsetAt?: string | null;
  replacementModelId?: string;
  contextTokens: number | null;
  maxOutputTokens: number | null;
  modalities: Array<'text' | 'image' | 'audio' | 'video'>;
  efforts: Array<{ id: string; selfDelegates: boolean | null }>;
  effortSupport: 'explicit' | 'not-applicable' | 'unknown';
  pricing: { costClass: 'economy' | 'standard' | 'premium' | 'unknown'; billing: 'metered' | 'subscription' | 'local' | 'unknown'; currency: 'USD'; inputPerMillion: number | null; outputPerMillion: number | null };
  dataUse: { processing: 'local' | 'remote' | 'unknown'; productImprovement: boolean | null; retentionDays: number | null };
  qualification: { status: 'qualified' | 'unqualified'; roles: string[]; fixtureDigest?: string; verifiedAt?: string; evidenceRef?: string };
  /** Stable digest of material source facts, independent of cache read time. */
  evidenceDigest?: string;
  conflicts?: Array<{
    field: string;
    evidence: Array<{ value: unknown; source: string; pointer: string; observedAt: string; digest: string }>;
  }>;
  provenance: Array<{ fields: string[]; source: string; kind: 'native' | 'official' | 'operator' | 'derived'; observedAt: string; digest: string; confidence: 'verified' | 'reported' | 'derived' | 'unknown' }>;
  firstObservedAt: string;
  fetchedAt: string;
  retiredAt: string | null;
  supersededBy?: string;
}

export interface WorkerDataPolicy {
  /** Literal project-relative files/subtrees denied to conductors at provider deploy. */
  localOnlyPaths?: string[];
  allowedProcessing?: Array<'local' | 'remote'>;
  allowProductImprovement?: boolean;
  allowUnknown?: boolean;
  maxRetentionDays?: number;
}
export interface WorkerRoleGuidance {
  /** Project alias constrained by this existing role. */
  baseRole?: ModelRole;
  groups: string[];
  tier: ModelTier;
  initialEffort: string | null;
  effortLadder: string[];
  escalateAfter?: number;
  maxEscalations?: number;
  deescalateAfter?: number;
  allowNotApplicableEffort?: boolean;
}
export interface WorkerSelectionPolicy {
  /** Prompt delegation policy; advisory until the topology measurement gate passes. */
  mode?: 'default' | 'advisory' | 'off';
  returnBudgetTokens?: number;
  /** Ranking among eligible tuples; ties retain configured order. */
  strategy?: 'cost-effective' | 'balanced' | 'quality';
  /** Automatic selection ceiling across roles; max-quality aliases flagship. */
  maxAutoTier?: ModelTier;
  roleGuidance?: Record<string, WorkerRoleGuidance>;
  guards?: {
    deniedEfforts?: string[];
    deniedModels?: string[];
    denySelfDelegation?: boolean;
    denyConductorWorkerExecution?: boolean;
    requireExactModel?: boolean;
    allowedVisibility?: Array<'listed' | 'hidden'>;
    allowedLifecycle?: Array<'active' | 'deprecated'>;
    minimumIdentityEvidence?: 'runtime-configured' | 'backend-attested';
  };
  dataPolicy?: WorkerDataPolicy;
  dataClasses?: Record<string, WorkerDataPolicy>;
  freshness?: { warnHours?: number; blockHours?: number; policyDays?: number };
  taskClasses?: Record<string, string>;
}
export interface WorkerPolicyOrigin {
  source: string;
  pointer: string;
  digest: string;
  authority: 'builtin' | 'user' | 'project';
  contribution: unknown;
}
export interface WorkerPolicyDiagnostic {
  /** When present, this diagnostic concerns only these roles. */
  roles?: string[];
  code: 'OG_HOST_ATTRIBUTION' | 'OG_HOST_CAPACITY' | 'OG_POLICY_RELAXATION' | 'OG_WORKER_CONTEXT_UNAVAILABLE' | 'OG_CONFIG_REFERENCE' | 'OG_EFFORT_DENIED' | 'OG_MODEL_UNAPPROVED' | 'OG_DATA_POLICY' | 'OG_PIN_MISMATCH' | 'OG_ADAPTER_UNQUALIFIED' | 'OG_ENVIRONMENT_MISMATCH' | 'OG_BUDGET_UNMEASURABLE' | 'OG_NATIVE_SANDBOX_UNAVAILABLE' | 'OG_SANDBOX_EXTERNAL';
  pointer: string;
  message: string;
  /** Fixed, non-sensitive invocation check identifier. */
  reason?: 'invocation_build_failed' | 'native_argv_invalid' | 'invocation_prepare_failed' | 'qualified_workspace_mismatch' | 'installation_recheck_unavailable' | 'brief_missing';
  /** Diagnostics block by default; optional evidence conflicts are advisory. */
  blocking?: boolean;
  origins?: WorkerPolicyOrigin[];
}

export interface ConfigDefaults {
  workerSelection?: WorkerSelectionPolicy;
  tier: ModelTier;
  provider: Provider;
}

/**
 * Shorthand aliases
 */
export interface Shorthand {
  [alias: string]: string;
}

/**
 * Model configuration v2 schema
 */
export interface ModelConfig {
  $schema?: string;
  $id?: string;
  title?: string;
  description?: string;
  version: string;
  lastUpdated?: string;
  defaults: ConfigDefaults;
  tiers: {
    [tier: string]: TierDefinition;
  };
  providers: {
    [provider: string]: ProviderDefinition;
  };
  agentRoleAssignments?: {
    [category: string]: AgentRoleAssignment;
  };
  shorthand?: Shorthand;
  _comments?: Record<string, string>;
}

/**
 * Legacy v1 model configuration (backwards compatibility)
 */
export interface ModelConfigV1 {
  [provider: string]: {
    reasoning?: { model: string; description?: string };
    coding?: { model: string; description?: string };
    efficiency?: { model: string; description?: string };
  } | { [key: string]: string };
}

/**
 * Resolved model information
 */
export interface ResolvedModel {
  modelId: string;
  provider: Provider;
  tier: ModelTier;
  role: ModelRole;
  source: 'cli' | 'agent' | 'project' | 'user' | 'default';
}

/**
 * Model resolver options
 */
export interface ModelResolverOptions extends FlagshipAuthority {
  provider?: Provider;
  tier?: ModelTier;
  respectMinimums?: boolean;
  overrides?: Record<string, string>;
}

/**
 * Agent override configuration (from user/project config)
 */
export interface AgentOverride {
  'model-tier'?: ModelTier;
  'model-override'?: string;
  rationale?: string;
}

/**
 * User/Project configuration structure
 */
export interface UserProjectConfig {
  defaults?: Partial<ConfigDefaults>;
  agentOverrides?: {
    [agentName: string]: AgentOverride;
  };
  customTiers?: {
    [tierName: string]: TierDefinition;
  };
  rationale?: string;
}

/**
 * Merged configuration with precedence
 */
export interface MergedModelConfig {
  workerPolicyOrigins?: Record<string, WorkerPolicyOrigin[]>;
  /** Explicit project declarations, including empty policies that have no leaf origins. */
  projectDataClasses?: string[];
  defaults: ConfigDefaults;
  tiers: { [tier: string]: TierDefinition };
  providers: { [provider: string]: ProviderDefinition };
  agentRoleAssignments: { [category: string]: AgentRoleAssignment };
  shorthand: Shorthand;
  agentOverrides: { [agentName: string]: AgentOverride };
}

/**
 * Tier information for listing
 */
export interface TierInfo {
  tier: ModelTier;
  description: string;
  costMultiplier: number;
}

/**
 * Validation result
 */
export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings?: string[];
}
