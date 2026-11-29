// Reconciles recorded authorization decisions in both directions against native effect evidence.
import { assertDecisionEffectBinding, decisionEffectId } from './decision-binding.js';
import { decisionEvidence, isDecisionReceipt, readDecisionReceipt, type DecisionReceipt } from './decision-evidence.js';
import { EffectLedgerError, integrityError, usageError } from './errors.js';
import type { EffectLedger } from './ledger.js';
import { assertEffectSchema } from './schema.js';
import type { DecodedLine } from './records.js';
import type { EffectPhase, EffectScope, EffectSubsystem, VerificationResult } from './types.js';
import { runVerifier } from './verifiers/registry.js';
import type { EffectVerifierRegistry } from './verifiers/types.js';
import type { VerifyLedgerOptions } from './verify.js';

export type DecisionState = 'grant fulfilled' | 'grant pending' | 'grant missing' | 'denial respected' | 'denial violated' | 'not recorded';
export interface DecisionEvent {
  effectId: string; role: 'effect' | 'compensation'; phase: EffectPhase; recordedAt: string; recordHash: string;
}
export interface ReconciledDecision {
  receiptEffectId: string; decision: DecisionReceipt['decision']; state: DecisionState; reason: string;
  ageSeconds: number; effectId?: string; verification?: VerificationResult; events: DecisionEvent[];
}
export interface DecisionReconciliation {
  schema: 'aiwg.effect.decision-reconcile.v1'; exitCode: number; scope: EffectScope; checkedAt: string;
  decisions: ReconciledDecision[]; denialCoverage: { status: 'recorded only' | 'not recorded'; records: number };
  unrecordedEffects: Array<{ effectId: string; status: 'not recorded' }>; failures: string[];
}
export interface DecisionReconcileOptions {
  /** The existing custom ledger stores authorization receipts; bindings select protected subsystems. */
  receipts: EffectLedger;
  ledger: (subsystem: EffectSubsystem) => EffectLedger;
  verifiers: EffectVerifierRegistry;
  effectSubsystem?: EffectSubsystem;
  scopeEndedAt?: string;
  trustedKeyids?: VerifyLedgerOptions['trustedKeyids'];
}

const occurred = (line: DecodedLine) => line.statement.predicate.phase === 'completed'
  || line.statement.predicate.verification?.result === 'present';
const event = (line: DecodedLine, role: DecisionEvent['role']): DecisionEvent => ({
  effectId: line.statement.predicate.effectId, role, phase: line.statement.predicate.phase,
  recordedAt: line.statement.predicate.recordedAt, recordHash: line.line.recordHash,
});

/** Read-only: never appends reconciliation records, consumes grants or repairs an index. */
export async function reconcileDecisions(options: DecisionReconcileOptions): Promise<DecisionReconciliation> {
  const checkedAt = options.receipts.now();
  const now = Date.parse(checkedAt);
  if (options.scopeEndedAt !== undefined && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(options.scopeEndedAt)
    || !Number.isFinite(Date.parse(options.scopeEndedAt)) || Date.parse(options.scopeEndedAt) > now
    || new Date(options.scopeEndedAt).toISOString().slice(0, 19) !== options.scopeEndedAt.slice(0, 19))) {
    throw usageError('Scope end must be a past or current UTC timestamp', 'invalid-scope-end');
  }
  const report: DecisionReconciliation = {
    schema: 'aiwg.effect.decision-reconcile.v1', exitCode: 0, scope: options.receipts.scope, checkedAt,
    decisions: [], denialCoverage: { status: 'not recorded', records: 0 }, unrecordedEffects: [], failures: [],
  };
  const snapshots = new Map<EffectSubsystem, DecodedLine[]>();
  const snapshot = async (subsystem: EffectSubsystem) => {
    if (!snapshots.has(subsystem)) {
      const ledger = options.ledger(subsystem);
      if (ledger.scope.tenant !== report.scope.tenant || ledger.scope.project !== report.scope.project
        || ledger.scope.subsystem !== subsystem) throw integrityError('decision-scope-mismatch');
      snapshots.set(subsystem, await decisionEvidence(ledger, { trustedKeyids: options.trustedKeyids }));
    }
    return snapshots.get(subsystem)!;
  };
  try {
    const receipts = await decisionEvidence(options.receipts, { trustedKeyids: options.trustedKeyids });
    snapshots.set(options.receipts.scope.subsystem, receipts);
    const linked = new Set<string>();
    for (const line of receipts.filter(line => isDecisionReceipt(line.statement.predicate))) {
      const predicate = line.statement.predicate;
      const receipt = await readDecisionReceipt(options.receipts, predicate);
      const item: ReconciledDecision = {
        receiptEffectId: predicate.effectId, decision: receipt.decision, state: 'not recorded', reason: 'effect-binding-not-recorded',
        ageSeconds: Math.max(0, (now - Date.parse(predicate.recordedAt)) / 1000), events: [],
      };
      report.decisions.push(item);
      if (receipt.decision === 'deny') report.denialCoverage.records++;
      if (!receipt.decisionEffect || receipt.decision === 'escalate') {
        if (receipt.decision === 'escalate') item.reason = 'denial-not-recorded';
        continue;
      }
      const binding = receipt.decisionEffect;
      assertDecisionEffectBinding(binding);
      const id = decisionEffectId(binding, report.scope);
      linked.add(id); item.effectId = id;
      const lines = await snapshot(binding.subsystem);
      const effects = lines.filter(line => line.statement.predicate.effectId === id);
      const compensations = lines.filter(line => line.statement.predicate.context?.compensatesEffectId === id);
      item.events = [...effects.map(line => event(line, 'effect')), ...compensations.map(line => event(line, 'compensation'))];
      const intent = effects.find(line => line.statement.predicate.phase === 'intent')?.statement.predicate;
      if (effects.some(line => line.statement.predicate.payloadDigest !== binding.payloadDigest)) throw integrityError('decision-payload-conflict');
      const native = await runVerifier(options.verifiers.get(binding.kind), {
        effectId: id, scope: { ...report.scope, subsystem: binding.subsystem }, kind: binding.kind, target: binding.target,
        context: binding.context, payloadDigest: binding.payloadDigest, intentRecordedAt: intent?.recordedAt ?? predicate.recordedAt,
        expected: { digest: binding.payloadDigest },
      });
      item.verification = native.observation.result;
      const happened = effects.some(occurred) || item.verification === 'present';
      const purged = effects.some(line => line.statement.predicate.phase === 'tombstone');
      if (receipt.decision === 'deny') {
        if (happened) { item.state = 'denial violated'; item.reason = 'effect-occurred'; }
        else if (purged || item.verification === 'unknown') { item.reason = purged ? 'effect-history-purged' : 'verification-unknown'; }
        else { item.state = 'denial respected'; item.reason = 'no-effect-observed'; }
      } else {
        const completed = effects.some(line => line.statement.predicate.phase === 'completed');
        const effective = (time?: string) => time !== undefined && Date.parse(time) <= now;
        if (completed && item.verification === 'present') { item.state = 'grant fulfilled'; item.reason = 'completed-and-present'; }
        else if (effective(binding.releasedAt) || effective(binding.expiresAt)) {
          item.state = 'grant pending'; item.reason = effective(binding.releasedAt) ? 'explicit-release' : 'explicit-expiry';
        } else if (purged || item.verification === 'unknown') {
          item.state = 'grant pending'; item.reason = purged ? 'effect-history-purged' : 'verification-unknown';
        } else if (effective(options.scopeEndedAt) || effective(binding.scopeEndedAt)) {
          item.state = 'grant missing'; item.reason = 'scope-ended-without-completed-effect';
        } else { item.state = 'grant pending'; item.reason = 'awaiting-completed-effect'; }
      }
    }
    // Check the selected effect scope too, so unlinked native effects expose coverage gaps.
    await snapshot(options.effectSubsystem ?? 'delivery');
    const unrecorded = new Set([...snapshots.values()].flat().filter(line =>
      line.statement.predicate.phase === 'intent' && !isDecisionReceipt(line.statement.predicate)
      && !line.statement.predicate.kind.startsWith('x.aiwg.authorization-')
      && !linked.has(line.statement.predicate.effectId)).map(line => line.statement.predicate.effectId));
    report.unrecordedEffects = [...unrecorded].sort().map(effectId => ({ effectId, status: 'not recorded' }));
    if (report.denialCoverage.records) report.denialCoverage.status = 'recorded only';
    report.exitCode = report.decisions.some(item => item.state === 'denial violated') ? 5
      : report.decisions.some(item => item.state === 'grant missing') ? 3
      : report.decisions.some(item => item.state === 'not recorded' || item.reason === 'verification-unknown' || item.reason === 'effect-history-purged') ? 4 : 0;
  } catch (error) {
    if (!(error instanceof EffectLedgerError) || error.exitCode !== 6) throw error;
    // Never retain affirmative judgments after any evidence integrity failure.
    report.decisions = []; report.unrecordedEffects = [];
    report.denialCoverage = { status: 'not recorded', records: 0 };
    report.failures.push(error.reason ?? 'decision-evidence-invalid'); report.exitCode = 6;
  }
  assertEffectSchema('decisionReconcile', report);
  return report;
}

export function decisionReconciliationText(report: DecisionReconciliation): string {
  return [
    `Decision reconciliation: ${report.decisions.length} decisions; exit ${report.exitCode}`,
    ...report.decisions.map(item => `${item.state}: ${item.receiptEffectId} (${item.reason}; age ${item.ageSeconds}s)`),
    `Denial coverage: ${report.denialCoverage.status} (${report.denialCoverage.records} recorded denials); unlinked effects: ${report.unrecordedEffects.length} (not recorded)`,
    ...report.failures.map(reason => `Integrity failure: ${reason}`),
  ].join('\n');
}
