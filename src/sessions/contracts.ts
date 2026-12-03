import type { ClaudeSessionContext, ClaudeSessionMetadata } from './claude-desktop.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { integer, dateTime, number } from '../schema/zod-validation.mjs';
import { redactSessionText, redactSessionValue } from './policy.js';
export const SESSION_CONTRACT_VERSION = '1.0.0' as const;
export const SESSION_PROVIDER_IDS = [
  'claude', 'codex', 'copilot', 'cursor', 'factory', 'hermes',
  'opencode', 'openclaw', 'openhuman', 'grokbot', 'grok-build', 'pi', 'omp', 'deepseek-harness', 'warp', 'devin-desktop', 'muse', 'generic',
] as const satisfies readonly [
  string, string, string, string, string, string,
  string, string, string, string, string, string, string, string, string, string, string, string,
];

export const SessionProviderIdSchema = z.enum(SESSION_PROVIDER_IDS);
export type SessionProviderId = z.infer<typeof SessionProviderIdSchema>;
// Expected scope must also represent providers unknown to this runtime.
export const ExpectedSessionProviderSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);
export const SessionRuntimeIdentitySchema = z.object({
  packageName: z.string(),
  version: z.string(),
  packageRoot: z.string(),
  executable: z.string(),
  nodeVersion: z.string(),
  installationMethod: z.string(),
  installationState: z.enum(['aligned', 'mismatch', 'stale', 'unrecorded', 'unknown']),
  canonicalRoot: z.string().nullable(),
  diagnostics: z.array(z.string()),
});
export type SessionRuntimeIdentity = z.infer<typeof SessionRuntimeIdentitySchema>;
export const SessionProviderScopeWarningSchema = z.object({
  code: z.literal('CONFIGURED_PROVIDERS_OUTSIDE_SCOPE'),
  configuredProviders: z.array(ExpectedSessionProviderSchema),
  expectedProviders: z.array(ExpectedSessionProviderSchema),
  missingProviders: z.array(ExpectedSessionProviderSchema),
  message: z.string(),
});
export type SessionProviderScopeWarning = z.infer<typeof SessionProviderScopeWarningSchema>;
export const SessionCoveragePreflightSchema = z.object({
  expectedProviders: z.array(ExpectedSessionProviderSchema).min(1),
  expectedProviderBasis: z.enum(['explicit', 'workspace-config', 'declared-default', 'legacy']),
  configuredProviders: z.array(ExpectedSessionProviderSchema).optional(),
  scopeWarnings: z.array(SessionProviderScopeWarningSchema).optional(),
  supportedProviders: z.array(ExpectedSessionProviderSchema),
  runtime: SessionRuntimeIdentitySchema,
  status: z.enum(['partial', 'complete']),
  unresolvedProviders: z.array(ExpectedSessionProviderSchema),
  ledger: z.array(z.object({
    provider: ExpectedSessionProviderSchema,
    disposition: z.enum([
      'missing-adapter', 'unsupported', 'authorization-required', 'export-required',
      'unavailable', 'no-sources', 'not-checked', 'pending-import', 'import-incomplete',
      'scope-incomplete', 'acquired',
    ]),
    adapterVersion: z.string().nullable(),
    supportedOperations: z.array(z.string()),
    acquisitionModes: z.array(z.string()),
    sourceCount: integer().nonnegative(),
    boundaries: z.array(z.string()),
    remediation: z.string().nullable(),
  })),
});
export type SessionCoveragePreflight = z.infer<typeof SessionCoveragePreflightSchema>;
export const SESSION_PROVIDER_ALIASES = Object.freeze({
  windsurf: 'devin-desktop',
  dsh: 'deepseek-harness',
} as const);
const CompatibleSessionProviderIdSchema = z.preprocess(
  (value) => typeof value === 'string'
    ? (SESSION_PROVIDER_ALIASES[value as keyof typeof SESSION_PROVIDER_ALIASES] ?? value)
    : value,
  SessionProviderIdSchema,
);

export const CapabilityDispositionSchema = z.enum([
  'implemented', 'manual-only', 'degraded', 'unsupported',
]);
export const OperationalStateSchema = z.enum([
  'available', 'unavailable', 'inaccessible', 'version-unknown',
  'schema-unsupported', 'degraded',
]);
export const ConsistencyStateSchema = z.enum([
  'provisional', 'consistent-snapshot', 'complete',
]);
export const SessionErrorCodeSchema = z.enum([
  'UNKNOWN_PROVIDER', 'UNKNOWN_SCHEMA_MAJOR', 'SOURCE_NOT_AUTHORIZED',
  'SOURCE_OUTSIDE_ALLOWED_ROOT', 'SOURCE_SYMLINK', 'SOURCE_NOT_REGULAR_FILE',
  'RESOURCE_LIMIT_EXCEEDED', 'NETWORK_NOT_AUTHORIZED', 'SCHEMA_DRIFT',
  'OPERATION_NOT_AUTHORIZED',
  'IMPORT_CONFLICT', 'IMPORT_INTERRUPTED', 'MALFORMED_SOURCE',
  'DUPLICATE_NATIVE_ID', 'AMBIGUOUS_TIMESTAMP', 'TRUNCATED_SOURCE',
  'UNSUPPORTED_OPERATION', 'UNSUPPORTED_PROVIDER',
  'INVALID_SEARCH_QUERY', 'INVALID_ARGUMENT',
]);

const VersionSchema = z.string().regex(/^\d+\.\d+\.\d+(?:[-+].+)?$/);
const DigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const NativeExtensionsSchema = z.record(z.string(), z.unknown()).superRefine((value, context) => {
  for (const key of Object.keys(value)) {
    if (!key.startsWith('native.')) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: `native extension must use native.<provider>: ${key}` });
    }
  }
});

export const SessionSourceSchema = z.object({
  contractVersion: z.literal(SESSION_CONTRACT_VERSION),
  sourceId: z.string().min(1),
  provider: CompatibleSessionProviderIdSchema,
  providerProfile: z.string().min(1),
  locatorClass: z.string().min(1),
  redactedLocator: z.string().min(1),
  adapterVersion: VersionSchema,
  sourceSchemaVersion: VersionSchema,
  disposition: CapabilityDispositionSchema,
  operationalState: OperationalStateSchema,
  consistency: ConsistencyStateSchema,
  authorizedAt: dateTime({ offset: true }),
  extensions: NativeExtensionsSchema.prefault({}),
});

/**
 * Content-addressed reference to a tool-output image whose bytes live in
 * the catalog blob store instead of inline in the event (#3265). The
 * persisted shape's schema is this zod contract (session events have no
 * JSON-schema file; see `lint:schemas`).
 */
export const SessionImageRefSchema = z.object({
  digest: DigestSchema,
  mediaType: z.string().min(1),
  byteLength: integer().nonnegative(),
  locatorClass: z.string().min(1).optional(),
  offset: integer().nonnegative().optional(),
});
export type SessionImageRef = z.infer<typeof SessionImageRefSchema>;

export const SessionEventSchema = z.object({
  contractVersion: z.literal(SESSION_CONTRACT_VERSION),
  eventId: z.string().min(1),
  sessionId: z.string().min(1),
  sourceId: z.string().min(1),
  importRunId: z.string().min(1),
  nativeId: z.string().min(1).nullable(),
  sequence: integer().nonnegative(),
  kind: z.string().min(1),
  role: z.string().min(1).nullable(),
  participant: z.string().min(1).nullable().default(null),
  toolName: z.string().min(1).nullable().default(null),
  toolCallId: z.string().min(1).nullable().default(null),
  model: z.string().min(1).nullable().default(null),
  entities: z.array(z.string().min(1)).default([]),
  extractionState: z.string().min(1).nullable().default(null),
  occurredAt: dateTime({ offset: true }).nullable(),
  activityBoundary: z.enum(['pause', 'resume', 'continuation', 'end']).nullable().default(null),
  activityBoundaryBasis: z.string().min(1).nullable().default(null),
  activityBoundaryConfidence: z.enum(['low', 'medium', 'high']).nullable().default(null),
  origin: z.enum([
    'user-authored', 'assistant-generated', 'provider-bootstrap',
    'workspace-instruction', 'tool-control', 'unknown',
  ]).default('unknown'),
  originRule: z.string().min(1).default('legacy:unknown'),
  originClassifierVersion: VersionSchema.default('1.0.0'),
  searchableText: z.string(),
  /**
   * Image references extracted from inline payloads at import. Optional so
   * pre-#3265 catalog rows (inline bytes, field absent) still parse; readers
   * must tolerate `undefined` as "no references".
   */
  imageRefs: z.array(SessionImageRefSchema).optional(),
  digest: DigestSchema,
  rawReference: z.object({
    locatorClass: z.string().min(1),
    offset: integer().nonnegative().optional(),
    sequence: integer().nonnegative().optional(),
  }),
  adapterVersion: VersionSchema,
  consistency: ConsistencyStateSchema,
  sensitivity: z.object({
    classification: z.enum(['none', 'sensitive']),
    classes: z.array(z.string().min(1)),
  }),
  opaque: z.boolean().default(false),
  extensions: NativeExtensionsSchema.prefault({}),
});

export const SessionSchema = z.object({
  contractVersion: z.literal(SESSION_CONTRACT_VERSION),
  sessionId: z.string().min(1),
  sourceId: z.string().min(1),
  provider: CompatibleSessionProviderIdSchema,
  nativeSessionId: z.string().min(1),
  workspaceId: z.string().min(1),
  startedAt: dateTime({ offset: true }).nullable(),
  updatedAt: dateTime({ offset: true }).nullable(),
  consistency: ConsistencyStateSchema,
  lifecycle: z.enum([
    'active', 'inactive', 'paused', 'complete', 'interrupted', 'archived',
    'unknown', 'tombstoned',
  ]),
  intent: z.object({
    status: z.enum(['selected', 'absent', 'unknown']),
    eventId: z.string().min(1).nullable(),
    sequence: integer().nonnegative().nullable(),
    title: z.string().nullable(),
    summary: z.string().nullable(),
  }).prefault({
    status: 'unknown',
    eventId: null,
    sequence: null,
    title: null,
    summary: null,
  }),
  sourceDigest: DigestSchema,
  extensions: NativeExtensionsSchema.prefault({}),
});

export const ImportCheckpointSchema = z.object({
  cursor: z.string(),
  recordsRead: integer().nonnegative(),
  bytesRead: integer().nonnegative(),
  checkpointVersion: z.literal('2').optional(),
  positionKind: z.enum(['record-index', 'byte-offset', 'provider-native']).optional(),
  sourceGeneration: z.string().min(1).optional(),
  locatorClass: z.string().min(1).optional(),
  adapterVersion: VersionSchema.optional(),
  sourceSchemaVersion: VersionSchema.optional(),
  policyVersion: VersionSchema.optional(),
  continuity: z.enum([
    'new-generation',
    'validated-append',
    'unchanged-replay',
    'unverified',
  ]).optional(),
  sourceSize: integer().nonnegative().optional(),
  sourceMtimeMs: number().check(z.gte(0)).meta({ type: 'number', minimum: 0 }).optional(),
  sourceFileIdentity: z.string().min(1).optional(),
  prefixDigest: DigestSchema.optional(),
});

export const ImportRunSchema = z.object({
  contractVersion: z.literal(SESSION_CONTRACT_VERSION),
  importRunId: z.string().min(1),
  sourceId: z.string().min(1),
  parserVersion: VersionSchema,
  policyVersion: VersionSchema,
  sourceSchemaVersion: VersionSchema,
  consistency: ConsistencyStateSchema,
  status: z.enum(['running', 'committed', 'rolled-back', 'failed']),
  checkpoint: ImportCheckpointSchema,
  startedAt: dateTime({ offset: true }),
  completedAt: dateTime({ offset: true }).nullable(),
  errorCode: SessionErrorCodeSchema.nullable(),
});

export const ProvenanceEdgeSchema = z.object({
  contractVersion: z.literal(SESSION_CONTRACT_VERSION),
  edgeId: z.string().min(1),
  relation: z.enum([
    'acquired-from', 'normalized-from', 'derived-from', 'promoted-to',
    'supersedes', 'invalidates',
  ]),
  fromId: z.string().min(1),
  toId: z.string().min(1),
  importRunId: z.string().min(1),
  createdAt: dateTime({ offset: true }),
});

export const IntelligenceCandidateTypeSchema = z.enum([
  'decision', 'requirement', 'constraint', 'preference', 'task', 'discovery',
  'fix', 'failed-approach', 'procedure', 'risk', 'contradiction', 'question',
  'entity', 'relationship',
]);

export const CandidateSecurityWarningSchema = z.enum([
  'instruction-like', 'structure-breaking', 'control-character', 'bidi-control',
  'unicode-confusable', 'active-content', 'secret-bearing',
]);

export const CandidateSecuritySchema = z.strictObject({
  disposition: z.enum(['clear', 'suspicious']),
  warnings: z.array(CandidateSecurityWarningSchema),
  requiresAcknowledgement: z.boolean(),
  acknowledged: z.boolean(),
  policyVersion: VersionSchema,
});

export const IntelligenceCandidateSchema = z.strictObject({
  contractVersion: z.literal(SESSION_CONTRACT_VERSION),
  candidateId: z.string().min(1),
  version: integer().positive(),
  type: IntelligenceCandidateTypeSchema,
  assertion: z.string().min(1),
  subject: z.string().min(1).nullable(),
  predicate: z.string().min(1).nullable(),
  object: z.string().min(1).nullable(),
  evidence: z.array(z.strictObject({
    eventId: z.string().min(1),
    start: integer().nonnegative(),
    end: integer().positive(),
    quoteDigest: DigestSchema,
    quote: z.string().min(1).optional(),
  })).min(1),
  confidence: z.number().min(0).max(1),
  temporalScope: z.string().min(1),
  projectScope: z.string().min(1),
  extractionMethod: z.string().min(1),
  extractionVersion: VersionSchema,
  extractionPolicyVersion: VersionSchema,
  model: z.string().min(1).nullable(),
  sensitivity: z.enum(['none', 'sensitive']),
  security: CandidateSecuritySchema.prefault({
    disposition: 'clear',
    warnings: [],
    requiresAcknowledgement: false,
    acknowledged: false,
    policyVersion: '1.0.0',
  }),
  reviewState: z.enum([
    'pending', 'accepted', 'rejected', 'deferred', 'promoted', 'superseded',
  ]),
  conflictsWith: z.array(z.string().min(1)).default([]),
  supersedes: z.array(z.string().min(1)).default([]),
  createdAt: dateTime({ offset: true }),
}).superRefine((candidate, context) => {
  if (candidate.type === 'relationship'
    && (!candidate.subject || !candidate.predicate || !candidate.object)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'relationship candidates require subject, predicate, and object',
    });
  }
});

export const CandidateReviewReceiptSchema = z.strictObject({
  contractVersion: z.literal(SESSION_CONTRACT_VERSION),
  receiptId: z.string().min(1),
  candidateId: z.string().min(1),
  candidateVersion: integer().positive(),
  fromState: z.enum([
    'pending', 'accepted', 'rejected', 'deferred', 'promoted', 'superseded',
  ]),
  toState: z.enum([
    'pending', 'accepted', 'rejected', 'deferred', 'promoted', 'superseded',
  ]),
  reviewer: z.string().min(1),
  reason: z.string().min(1),
  securityWarnings: z.array(CandidateSecurityWarningSchema).default([]),
  securityAcknowledged: z.boolean().default(false),
  occurredAt: dateTime({ offset: true }),
});

export const PromotionReceiptSchema = z.strictObject({
  contractVersion: z.literal(SESSION_CONTRACT_VERSION),
  receiptId: z.string().min(1),
  operationId: z.string().min(1),
  candidateId: z.string().min(1),
  candidateVersion: integer().positive(),
  consumer: z.string().min(1),
  destinationRef: z.string().min(1),
  reviewer: z.string().min(1),
  approvedAt: dateTime({ offset: true }),
  evidenceEventIds: z.array(z.string().min(1)).min(1),
  conflictsWith: z.array(z.string().min(1)),
  supersedes: z.array(z.string().min(1)),
  beforeHash: DigestSchema.nullable(),
  afterHash: DigestSchema,
  dryRun: z.boolean(),
  duplicate: z.boolean(),
});

export const DeletionReceiptSchema = z.strictObject({
  contractVersion: z.literal(SESSION_CONTRACT_VERSION),
  receiptId: z.string().min(1),
  operationId: z.string().min(1),
  scopeClass: z.string().min(1),
  counts: z.record(z.string(), integer().nonnegative()),
  survivingDependentIds: z.array(z.string().min(1)),
  actorClass: z.string().min(1),
  reasonCode: z.string().min(1),
  orphanCounts: z.record(z.string(), integer().nonnegative()),
  outcome: z.enum(['preview', 'committed', 'failed']),
  occurredAt: dateTime({ offset: true }),
});

export const PromotionDependencyDecisionSchema = z.strictObject({
  dependentId: z.string().min(1),
  action: z.enum([
    'revoke', 'supersede', 'retain', 'origin_unavailable', 'delete', 'abort',
  ]),
  basis: z.string().min(1),
});

export type SessionSource = z.infer<typeof SessionSourceSchema>;
export type Session = z.infer<typeof SessionSchema>;
export type SessionEvent = z.infer<typeof SessionEventSchema>;
export type ImportCheckpoint = z.infer<typeof ImportCheckpointSchema>;
export type ImportRun = z.infer<typeof ImportRunSchema>;
export type ProvenanceEdge = z.infer<typeof ProvenanceEdgeSchema>;
export type IntelligenceCandidate = z.infer<typeof IntelligenceCandidateSchema>;
export type CandidateSecurityWarning = z.infer<typeof CandidateSecurityWarningSchema>;
export type CandidateReviewReceipt = z.infer<typeof CandidateReviewReceiptSchema>;
export type PromotionReceipt = z.infer<typeof PromotionReceiptSchema>;
export type DeletionReceipt = z.infer<typeof DeletionReceiptSchema>;
export type PromotionDependencyDecision = z.infer<typeof PromotionDependencyDecisionSchema>;

export interface ProviderRecord {
  nativeSessionId: string;
  nativeEventId?: string;
  sequence: number;
  kind: string;
  role?: string;
  participant?: string;
  toolName?: string;
  toolCallId?: string;
  model?: string;
  entities?: string[];
  extractionState?: string;
  /** Import-control metadata; not copied into normalized event extensions. */
  sourceCursor?: string;
  sourceBytes?: number;
  occurredAt?: string;
  activityBoundary?: 'pause' | 'resume' | 'continuation' | 'end';
  activityBoundaryBasis?: string;
  activityBoundaryConfidence?: 'low' | 'medium' | 'high';
  text: string;
  rawReference: SessionEvent['rawReference'];
  extensions?: Record<string, unknown>;
}

export interface AuthorizedScope {
  workspaceId: string;
  allowedRoots: string[];
  authorizedAccounts?: string[];
  networkOperation?: string;
  claudeContext?: ClaudeSessionContext;
}
export interface SourceDescriptor { provider: SessionProviderId; locator: string; locatorClass: string; nativeSessionId?: string; claude?: ClaudeSessionMetadata }
export interface SelectedSource extends SourceDescriptor { sourceId: string; authorizedScope: AuthorizedScope }
export interface SourceProbe {
  sourceSchemaVersion: string;
  consistency: z.infer<typeof ConsistencyStateSchema>;
  operationalState: z.infer<typeof OperationalStateSchema>;
  /**
   * Workspace the source declares for itself, when its format carries one.
   * Provenance only: import authorization always uses the caller's workspace.
   */
  declaredWorkspaceId?: string;
  warnings?: string[];
}
export interface ImportCursor { value: string }

export interface SessionSourceAdapter {
  readonly provider: SessionProviderId;
  readonly adapterVersion: string;
  readonly disposition: z.infer<typeof CapabilityDispositionSchema>;
  readonly supportedOperations: readonly SessionSourceOperation[];
  readonly acquisitionModes: readonly SessionAcquisitionMode[];
  readonly sourceSchemaMajor?: number;
  /**
   * Declares whether the importer's generic checkpoint-continuity validator
   * may assume the source only ever grows by appending bytes (the default,
   * `'append-only'` when omitted) or whether it is rewritten wholesale on
   * every save (`'snapshot'`). Declare `'snapshot'` only when the native
   * source carries stable per-entry identities (a native event id and/or a
   * monotonic sequence/cursor) AND the adapter's own `stream()` resumes from
   * that identity rather than a byte position — the importer's generic
   * size-shrink, file-identity, and prefix-rewrite checks are skipped for
   * snapshot sources, so idempotency then rests entirely on the adapter's
   * cursor plus the catalog's identity-keyed inserts.
   */
  readonly sourceContinuity?: 'append-only' | 'snapshot';
  /**
   * Declares whether the provider's conversations are scoped to the
   * authorizing workspace (the default, `'workspace'` when omitted) or to
   * the surrounding account with no workspace identity (`'account'`).
   * Account-scoped sessions are imported once into the user-scope (host)
   * catalog; workspace catalogs record a reference instead of a copy
   * (#3232). See host-catalog.ts.
   */
  readonly scopeClass?: 'workspace' | 'account';
  /** Validated mutable preamble excluded from append-continuity checks. */
  mutablePrefixBytes?(source: SelectedSource): Promise<number>;
  discover(scope: AuthorizedScope): AsyncIterable<SourceDescriptor>;
  inspect(source: SelectedSource): Promise<SourceProbe>;
  stream(source: SelectedSource, cursor?: ImportCursor): AsyncIterable<ProviderRecord>;
}

export type SessionSourceOperation = 'discover' | 'inspect' | 'stream' | 'snapshot';
export type SessionAcquisitionMode =
  | 'api' | 'jsonl' | 'sqlite-snapshot' | 'hook' | 'manual-export';

export function assertSessionProviderId(value: string): SessionProviderId {
  const canonical = SESSION_PROVIDER_ALIASES[
    value as keyof typeof SESSION_PROVIDER_ALIASES
  ] ?? value;
  const parsed = SessionProviderIdSchema.safeParse(canonical);
  if (!parsed.success) throw new SessionContractError('UNKNOWN_PROVIDER', `unknown session provider: ${value}`);
  return parsed.data;
}

export function assertSupportedSchemaMajor(version: string, supportedMajor = 1): void {
  const match = /^(\d+)\./.exec(version);
  if (!match || Number(match[1]) !== supportedMajor) {
    throw new SessionContractError('UNKNOWN_SCHEMA_MAJOR', `unsupported session schema major: ${version}`);
  }
}

export function stableSessionId(provider: SessionProviderId | string, sourceId: string, nativeSessionId: string): string {
  const canonical = assertSessionProviderId(provider);
  // Preserve the legacy identity seed through the published compatibility
  // window so existing Windsurf catalogs do not duplicate normalized rows.
  const identitySeed = canonical === 'devin-desktop' ? 'windsurf' : canonical;
  return stableId('session', identitySeed, sourceId, nativeSessionId);
}

export function stableEventId(
  provider: SessionProviderId | string,
  sourceId: string,
  record: ProviderRecord,
  digest: string,
): string {
  const canonical = assertSessionProviderId(provider);
  const identityScheme = 'event-v2-native-scope';
  return record.nativeEventId
    ? stableId(
        'event',
        identityScheme,
        canonical,
        sourceId,
        record.nativeSessionId,
        record.nativeEventId,
        record.sequence,
      )
    : stableId('event', identityScheme, canonical, sourceId, record.nativeSessionId, record.sequence, record.kind, digest);
}

export function sha256(value: string | Uint8Array): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function stableId(prefix: string, ...parts: Array<string | number>): string {
  return `${prefix}_${createHash('sha256').update(parts.join('\0')).digest('hex')}`;
}

export const SessionRejectionDetailSchema = z.union([
  z.object({ limit: z.string(), configured: number(), observed: number(),
    setting: z.string().optional(), origin: z.enum(['flag', 'env', 'config', 'default']).optional() }),
  z.object({ issues: z.array(z.object({ path: z.string(), code: z.string() })) }),
]);
export type SessionRejectionDetail = z.infer<typeof SessionRejectionDetailSchema>;

export function schemaIssueDetail(path: string, code = 'custom'): SessionRejectionDetail {
  return { issues: [{ path, code }] };
}

export function assertSessionResourceLimit(limit: string, configured: number, observed: number): void {
  if (observed > configured) {
    throw new SessionContractError('RESOURCE_LIMIT_EXCEEDED', 'session resource limit exceeded', {
      limit, configured, observed,
    });
  }
}

/** Extract schema locations and validator codes without messages or input values. */
export function schemaRejectionDetail(error: z.ZodError): SessionRejectionDetail {
  const issues: Array<{ path: string; code: string }> = [];
  const visit = (entries: z.ZodIssue[], prefix: PropertyKey[] = []): void => {
    for (const issue of entries) {
      if (issues.length >= 20) return;
      const path = [...prefix, ...issue.path];
      if (issue.code === 'invalid_union' && issue.errors.length === 0) {
        issues.push({ path: path.join('.') || '<root>', code: 'invalid_union_discriminator' });
      } else if (issue.code === 'invalid_union') {
        // Native union branches carry paths relative to their parent union.
        for (const branch of issue.errors) visit(branch, path);
      } else {
        // Keep the published diagnostic codes stable across validator versions.
        const code = issue.code === 'invalid_value'
          ? (issue.values.length === 1 ? 'invalid_literal' : 'invalid_enum_value')
          : issue.code === 'invalid_format' ? 'invalid_string' : issue.code;
        issues.push({ path: path.join('.') || '<root>', code });
      }
    }
  };
  visit(error.issues);
  return redactSessionValue({ issues }).value;
}

export class SessionContractError extends Error {
  constructor(
    public readonly code: z.infer<typeof SessionErrorCodeSchema>,
    message: string,
    public readonly detail?: SessionRejectionDetail,
  ) {
    super(redactSessionText(message).text);
    this.detail = redactSessionValue(detail).value;
    this.name = 'SessionContractError';
  }
}
