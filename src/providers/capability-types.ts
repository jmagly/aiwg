import type { SurfaceCapabilityOverlay, SchedulingBackend, CapabilityEvidence } from './capability-surfaces.js';

export type ProviderStatus = 'stable' | 'experimental' | 'deprecated';

export type FeatureKey =
  | 'cron'
  | 'agent_teams'
  | 'tasks'
  | 'mcp'
  | 'behaviors'
  | 'mission_control'
  | 'daemon'
  | 'artifacts'
  | 'browser_preview'
  | 'computer_use'
  | 'cross_session_messaging'
  | 'worktree_isolation'
  | 'pr_ci_monitor'
  | 'remote_execution';

/**
 * Daemon support tier for a provider.
 *
 * `scheduled` describes provider-owned background jobs, not a resident AIWG
 * daemon. See the Proposed ADR in docs/providers/claude-desktop-capabilities.md.
 * Existing base providers retain their declared tiers.
 *
 * @issue #656
 */
export type DaemonTier = 'native' | 'pty-adapter' | 'scheduled' | 'unsupported';

export type EmulationStrategy =
  | 'native'
  | 'hooks'
  | 'aiwg-mc'
  | 'aiwg-schedule'
  | 'aiwg-daemon'
  | 'external-trigger'
  | null;

export function isExternalStrategy(strategy: EmulationStrategy): boolean {
  return strategy === 'external-trigger';
}

export type DeployTarget = 'project' | 'home' | 'mixed';

export interface ArtifactPaths {
  agents: string;
  commands: string;
  skills: string;
  skills_cross_agent?: string;
  rules: string;
  behaviors: string | null;
}

export interface HookWiring {
  at_link_support: boolean;
  hook_file?: string;
  hook_directive?: string;
  fallback?: string;
  context_file: string;
}

/**
 * S0 route-feasibility evidence (B-OG-27). One row per matrix provider:
 * whether the target is in or out of MVP worker scope, the identity
 * evidence class, the native evidence channel, hidden fan-out state, and
 * the synthetic probe budget and its operator authorization provenance.
 * Help text, flag acceptance and worker echoes never qualify; unknown fan-out blocks
 * strict use. Final qualification stays with B-OG-07/08/09/28.
 */
export type RouteFeasibilityScope = 'in' | 'out';

export type RouteIdentityClass =
  | 'backend-attested'
  | 'runtime-configured-only'
  | 'unavailable';

export type RouteEvidenceGrade = 'H' | 'R' | 'D';

export type RouteFanout = 'none' | 'controlled' | 'unknown';

export type RouteProbeBudget = {
  calls: number;
  tokens: number;
} & (
  | { status: 'proposed' }
  | {
    status: 'authorized';
    authorized_by: string;
    /** ISO calendar date (YYYY-MM-DD). */
    authorized_at: `${number}-${number}-${number}`;
    hosts: [string, ...string[]];
  }
);

/**
 * S1 coverage reconciliation (B-OG-47). One normalized row per matrix
 * provider: the profile-qualification issue for IN rows, the date its
 * evidence/sources were last checked, and whether authenticated live
 * qualification exists (doc/help/source evidence never sets it). OUT rows
 * carry the concrete interface gap; OUT and promoted rows carry the
 * upstream recheck result. No row stores a fabricated command.
 */
export interface RouteCoverage {
  profile_issue: `roctinam/aiwg#${number}` | null;
  /** ISO calendar date (YYYY-MM-DD) the cited evidence was last checked. */
  source_date: `${number}-${number}-${number}`;
  live_qualified: boolean;
  sources: [string, ...string[]];
  exclusion_gap?: string;
  recheck?: string;
}

export interface RouteFeasibility {
  scope: RouteFeasibilityScope;
  identity: RouteIdentityClass;
  evidence: RouteEvidenceGrade;
  channel: string;
  fanout: RouteFanout;
  probe_budget: RouteProbeBudget;
  coverage?: RouteCoverage;
}

export interface ProviderCapabilities {
  surfaces?: Record<string, SurfaceCapabilityOverlay>;
  scheduling?: Record<string, SchedulingBackend>;
  feature_evidence?: Partial<Record<FeatureKey, CapabilityEvidence>>;
  display_name: string;
  byok?: {
    status: 'verified' | 'documented' | 'unverified';
    settings: string[];
    verification: string;
    notes: string;
    docs: string;
  };
  aliases?: string[];
  route_feasibility?: RouteFeasibility;
  status: ProviderStatus;
  /** Primary daemon support tier. @issue #656 */
  daemon_tier: DaemonTier;
  /** True if the provider also supports the PTY adapter as a secondary mode. @issue #656 */
  daemon_pty_adapter: boolean;
  artifact_paths: ArtifactPaths;
  native_features: Record<FeatureKey, boolean>;
  emulation: Record<FeatureKey, EmulationStrategy>;
  hook_wiring: HookWiring;
  deploy_target: DeployTarget;
  aggregated_output: boolean;
  agent_capabilities?: Record<string, AgentCapabilities>;
  /** Native interactive-question (UX) support. Absent => unknown / markdown fallback. @issue #1668 */
  interaction?: InteractionCapabilities;
}

/**
 * Describes how a provider supports structured interactive questions
 * (e.g. Claude Code's AskUserQuestion, Codex's request_user_input / MCP elicitation).
 * Consumed by the native-ux-tools rule and steward routing. @issue #1668
 */
export interface InteractionCapabilities {
  /**
   * - `native`     — agent may call a structured-question tool directly
   * - `mode_gated` — tool exists but is gated by mode/feature flag (often off by default)
   * - `mcp_only`   — structured questions reach the user only via MCP elicitation
   * - `none`       — no native mechanism; markdown fallback
   */
  paths?: Record<string, CapabilityEvidence & { tool?: string }>;
  structured_questions: 'native' | 'mode_gated' | 'mcp_only' | 'none';
  /** Name of the agent-facing tool, when one exists. */
  tool?: string;
  /** Feature flag gating the tool, when mode_gated. */
  feature_flag?: string;
  /** Whether the agent-facing tool is available by default. */
  default_available?: boolean;
  /** MCP elicitation support level, when applicable. */
  mcp_elicitation?: 'stable' | 'experimental' | 'none';
  /** Fallback mechanism when the native tool is unavailable. */
  fallback?: string;
  notes?: string;
}

export interface AgentCapabilities {
  context_window?: number;
  max_output_tokens?: number;
  max_tool_calls?: number;
  max_concurrent_subagents?: number;
  supports_streaming?: boolean;
  million_context_requires_extra_usage?: boolean;
  quota_available?: boolean;
  notes?: string;
  recovery?: Record<string, string>;
}

export type DispatchPreflightStatus =
  | 'ok'
  | 'would_overflow'
  | 'quota_unavailable'
  | 'tool_budget_exceeded'
  | 'unknown_provider';

export interface DispatchPreflightInput {
  provider: string;
  agentType?: string;
  promptTokens?: number;
  contextTokens?: number;
  outputTokens?: number;
  toolCalls?: number;
  requiresMillionContext?: boolean;
}

export interface DispatchPreflightResult {
  status: DispatchPreflightStatus;
  provider: string;
  agentType: string;
  estimatedTokens: number;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  maxToolCalls: number | null;
  recoveryHint: string | null;
  message: string;
}

export interface FeatureDefinition {
  description: string;
  native_example: string | null;
  emulation_strategies: Record<string, string>;
}

export interface CapabilityMatrix {
  version: string;
  providers: Record<string, ProviderCapabilities>;
  features: Record<FeatureKey, FeatureDefinition>;
}

