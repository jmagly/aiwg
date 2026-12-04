import { createHash } from 'node:crypto';
import {
  DECISION_API_VERSION_STRUCTURED, DECISION_LIFECYCLE_SURFACES, DECISION_LIFECYCLE_VERSION,
  artifactPin, generateDecisionFeatureSet,
  type DecisionBinding, type DecisionDefinition, type DecisionFeatureExportPolicy,
  type DecisionFeatureSourceLifecycleStore, type DecisionLifecycleHold, type DecisionLifecyclePolicy,
  type DecisionLifecycleReference, type DecisionLifecycleReferenceState, type DecisionLifecycleTombstone,
  type DecisionResult, type DecisionRuleset, type RulesetResult,
} from '../../../src/decision/index.js';

export function definition(alias: string, kind: 'choice' | 'ordinal-score' | 'truth-probability'): DecisionDefinition {
  const answer = kind === 'choice'
    ? { kind, options: [{ id: 'yes', description: 'yes' }, { id: 'no', description: 'no' }, { id: 'none', description: 'none' }] }
    : kind === 'ordinal-score' ? { kind, levels: ['low', 'medium', 'high'] }
      : { kind, trueDescription: 'true', falseDescription: 'false' };
  return {
    apiVersion: DECISION_API_VERSION_STRUCTURED,
    kind: 'DecisionDefinition',
    metadata: { id: `decision-${alias}`, version: '1.0.0', description: alias },
    spec: { purpose: alias, inputSchema: { type: 'object' }, question: `question-${alias}`, answer, requiredCapabilities: [] },
  } as DecisionDefinition;
}

export const definitions = {
  category: definition('category', 'choice'),
  severity: definition('severity', 'ordinal-score'),
  risk: definition('risk', 'truth-probability'),
};

export function ruleset(): DecisionRuleset {
  return {
    apiVersion: DECISION_API_VERSION_STRUCTURED,
    kind: 'DecisionRuleset',
    metadata: { id: 'triage-ruleset', version: '1.0.0', description: 'triage' },
    spec: {
      purpose: 'triage',
      inputSchema: { type: 'object' },
      evaluations: [
        { alias: 'category', decision: artifactPin(definitions.category), inputPointer: '' },
        { alias: 'severity', decision: artifactPin(definitions.severity), inputPointer: '' },
        { alias: 'risk', decision: artifactPin(definitions.risk), inputPointer: '' },
      ],
      rules: [{
        id: 'manual-review',
        priority: 1,
        when: { op: 'eq', left: { source: 'input', pointer: '/never' }, right: true },
        outcome: { route: 'review' },
      }],
      composition: 'collect',
      conflict: 'review',
      defaultOutcome: { route: 'review' },
      failureOutcome: { route: 'review' },
      outputSchema: { type: 'object' },
    },
  };
}

export function binding(sourceRuleset = ruleset()): DecisionBinding {
  return {
    apiVersion: DECISION_API_VERSION_STRUCTURED,
    kind: 'DecisionBinding',
    metadata: { id: 'triage-binding', version: '1.0.0', description: 'binding' },
    spec: {
      ruleset: artifactPin(sourceRuleset),
      totalTimeoutMs: 1000,
      maxAttempts: 1,
      concurrency: 1,
      evaluations: Object.fromEntries(sourceRuleset.spec.evaluations.map(entry => [entry.alias, { targets: [{
        adapter: 'jev',
        adapterVersion: '2026-09-24',
        model: 'jev-fixture',
        credentialRef: 'typesafe-api',
        requiredCapabilities: [],
        acceptance: { mode: 'typed-value' },
        timeoutMs: 1000,
        retry: { maxRetries: 0, initialDelayMs: 1, maxDelayMs: 1 },
      }], fallbackOn: [] }])),
    },
  };
}

export function policy(): DecisionFeatureExportPolicy {
  return {
    tenantId: 'tenant',
    projectId: 'project',
    actorId: 'actor',
    recipient: 'offline-lab',
    purpose: 'feature-export-smoke',
    datasetPolicyId: 'dataset-policy-v1',
    accessScope: 'feature-exporter',
    operations: ['create', 'list', 'read', 'export', 'delete', 'share'],
    allowExternalDelivery: true,
    allowRawState: false,
    allowOutcomeLabels: false,
    reidentificationCanary: 'CANARY_NEVER_IN_FEATURES',
  };
}

export function lifecyclePolicy(): DecisionLifecyclePolicy {
  const rule = { classification: 'restricted' as const, accessScopes: ['feature-exporter'], retentionMs: 86_400_000,
    export: 'sanitized' as const, deletion: 'tombstone' as const, backup: 'expire-with-primary' as const };
  return { version: DECISION_LIFECYCLE_VERSION,
    surfaces: Object.fromEntries(DECISION_LIFECYCLE_SURFACES.map(surface => [surface, { ...rule }])) as DecisionLifecyclePolicy['surfaces'] };
}

export function featureSet() {
  const sourceRuleset = ruleset();
  return generateDecisionFeatureSet({
    id: 'triage-features',
    version: '1.0.0',
    description: 'triage feature set',
    ruleset: sourceRuleset,
    binding: binding(sourceRuleset),
    definitions,
    compatibleServedModels: { category: ['jev-fixture-v1'], severity: ['jev-fixture-v1'], risk: ['jev-fixture-v1'] },
    calibration: { risk: { calibrationRef: 'calibration:risk@sha256:1234', maxAgeMs: 1000, recordedAtEpochMs: 100 } },
    privacy: {
      classification: 'restricted',
      retentionMs: 86_400_000,
      accessScope: 'feature-exporter',
      exportPolicyId: 'dataset-policy-v1',
      deletion: 'tombstone',
      lifecycleSurface: 'export',
    },
  });
}

export function decision(alias: keyof typeof definitions, value: string | number,
  distribution: Record<string, number> | null, source: 'provider' | 'model-self-report' = 'provider'): DecisionResult {
  const sourceRuleset = ruleset();
  const sourceBinding = binding(sourceRuleset);
  return {
    apiVersion: DECISION_API_VERSION_STRUCTURED,
    kind: 'DecisionResult',
    metadata: { id: `result-${alias}`, version: '1.0.0', description: alias },
    spec: {
      decision: artifactPin(definitions[alias]),
      ruleset: artifactPin(sourceRuleset),
      binding: artifactPin(sourceBinding),
      alias,
      runId: 'run-1',
      invocationId: 'invocation-1',
      status: 'success',
      value,
      reason: 'none',
      uncertainty: {
        source,
        profile: source === 'provider' ? 'typesafe-distribution-v1' : 'llm-self-report-v1',
        calibration: 'measured',
        confidence: source === 'model-self-report' ? 0.61 : 0.9,
        distribution,
        calibrationRef: alias === 'risk' ? 'calibration:risk@sha256:1234' : null,
        ...(alias === 'risk' ? { calibratedRisk: { value: 0.08, calibrationRef: 'calibration:risk@sha256:1234' } } : {}),
      },
      attempts: [{
        ordinal: 1,
        adapter: 'jev',
        adapterVersion: '2026-09-24',
        requestedModel: 'jev-fixture',
        actualModel: 'jev-fixture-v1',
        subagent: null,
        status: 'success',
        reason: 'none',
        durationMs: 5,
        usage: { inputTokens: null, outputTokens: null, costUsd: null },
        requestId: null,
      }],
    },
  };
}



export function mutateCsvCell(payload: string, column: string, value: string): string {
  const rows = payload.trimEnd().split('\n');
  const header = rows[0]!.split(',');
  const index = header.indexOf(column);
  if (index < 0) throw new Error(`missing CSV column ${column}`);
  const cells = parseSimpleCsvRow(rows[1]!);
  cells[index] = value;
  rows[1] = cells.map(cell => /[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell).join(',');
  return `${rows.join('\n')}\n`;
}

function parseSimpleCsvRow(row: string): string[] {
  const cells: string[] = [];
  let cell = ''; let quoted = false;
  for (let index = 0; index < row.length; index++) {
    const char = row[index]!;
    if (quoted) {
      if (char === '"' && row[index + 1] === '"') { cell += '"'; index++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { cells.push(cell); cell = ''; }
    else cell += char;
  }
  cells.push(cell);
  return cells;
}

function qualificationIntegrity(decision: 'PROMOTE' | 'HOLD' | 'ROLLBACK' = 'HOLD') {
  return {
    sample_n: 12,
    uncertainty: { method: 'heldout' },
    paired_baseline: null,
    integrity_mode: 'offline-deterministic',
    fresh_workspace_required: true,
    fresh_workspace_verified: true,
    integrity_state: decision === 'PROMOTE' ? 'clean' : 'hold',
    trusted_score_source: 'fixture-heldout',
    compromise_labels: [],
    weak_signal_reason: decision === 'PROMOTE' ? null : 'fixture hold',
    release_gate: { decision, reasons: decision === 'PROMOTE' ? [] : ['fixture hold'] },
  } as const;
}


export function qualificationRelease(decision: 'PROMOTE' | 'HOLD' | 'ROLLBACK' = 'HOLD') {
  const fields = {
    schemaVersion: 'decision-qualification-release/v1' as const,
    runId: `feature-export-${decision.toLowerCase()}`,
    sourceCommit: '0123456789abcdef0123456789abcdef01234567',
    dirty: false,
    environment: 'unit',
    commands: ['vitest feature-export'],
    pins: {},
    budgets: {},
    actuals: {},
    reviewer: null,
    suites: [],
    gates: [],
    integrity: qualificationIntegrity(decision),
    benchmark: null,
    metrics: null,
    integritySnapshot: null,
    cacheLayers: null,
    decision,
  };
  return { ...fields, digest: `sha256:${createHash('sha256').update(JSON.stringify(fields)).digest('hex')}` as const };
}

export class LifecycleFixtureStore implements DecisionFeatureSourceLifecycleStore {
  readonly registered: Array<{ subject: string; reference: DecisionLifecycleReference }> = [];
  readonly tombstones: DecisionLifecycleTombstone[] = [];
  private readonly activeHolds: DecisionLifecycleHold[] = [];

  async register(subject: string, reference: { surface: 'export'; opaqueId: string }): Promise<void> {
    this.registered.push({ subject, reference });
  }

  async erase(reference: DecisionLifecycleReference): Promise<void> {
    const linked = this.registered.find(item => item.reference.surface === reference.surface && item.reference.opaqueId === reference.opaqueId);
    if (linked) this.registered.splice(this.registered.indexOf(linked), 1);
  }

  async tombstone(value: DecisionLifecycleTombstone): Promise<void> {
    this.tombstones.push(structuredClone(value));
  }

  async links(subject: string): Promise<DecisionLifecycleReference[]> {
    return this.registered.filter(item => item.subject === subject).map(item => structuredClone(item.reference));
  }

  async holds(subject: string): Promise<DecisionLifecycleHold[]> {
    return this.activeHolds.filter(hold => hold.subject === subject).map(hold => structuredClone(hold));
  }

  async recordHold(hold: DecisionLifecycleHold): Promise<void> {
    this.activeHolds.push(structuredClone(hold));
  }

  async releaseHold(hold: DecisionLifecycleHold): Promise<void> {
    const found = this.activeHolds.find(item => item.subject === hold.subject && item.reason === hold.reason);
    if (found) this.activeHolds.splice(this.activeHolds.indexOf(found), 1);
  }

  async resolveReference(reference: DecisionLifecycleReference): Promise<DecisionLifecycleReferenceState> {
    const tombstone = this.tombstones.find(item => item.reference.surface === reference.surface && item.reference.opaqueId === reference.opaqueId);
    if (tombstone) return { state: 'tombstoned', reference: structuredClone(reference), deletedAt: tombstone.deletedAt };
    if (this.registered.some(item => item.reference.surface === reference.surface && item.reference.opaqueId === reference.opaqueId)) {
      return { state: 'linked', reference: structuredClone(reference) };
    }
    return { state: 'unknown', reference: structuredClone(reference) };
  }
}

export function result(): RulesetResult {
  const sourceRuleset = ruleset();
  const sourceBinding = binding(sourceRuleset);
  return {
    apiVersion: DECISION_API_VERSION_STRUCTURED,
    kind: 'RulesetResult',
    metadata: { id: 'ruleset-result', version: '1.0.0', description: 'result' },
    spec: {
      ruleset: artifactPin(sourceRuleset),
      binding: artifactPin(sourceBinding),
      runId: 'run-1',
      invocationId: 'invocation-1',
      status: 'completed',
      reason: 'none',
      outcome: { route: 'review' },
      matchedRules: [],
      evaluations: {
        category: decision('category', 'yes', { yes: 0.5, no: 0.5, none: 0 }),
        severity: decision('severity', 1, { 0: 0.5, 1: 0, 2: 0.5 }),
        risk: decision('risk', 0.73, null),
      },
      batchRequests: [{
        groupId: 'batch-1',
        ordinal: 1,
        questionIds: ['category', 'severity', 'risk'],
        usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
        requestId: null,
      }],
    },
  };
}

