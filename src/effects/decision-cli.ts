// Connects the existing effect verify handler to receipt reconciliation across ledger scopes.
import { effectSession, openLedger, type Session } from './host.js';
import { reconcileDecisions, decisionReconciliationText } from './decision-reconcile.js';
import type { EffectSubsystem } from './types.js';
import type { EffectVerifierRegistry } from './verifiers/types.js';
import type { EffectLedger } from './ledger.js';

export async function runDecisionVerify(session: Session, registry: EffectVerifierRegistry, scopeEndedAt?: string, trustedKeyids?: string[]) {
  const ledgers = new Map<EffectSubsystem, EffectLedger>();
  for (const subsystem of ['custom', 'delivery', 'review', 'job'] as const) {
    ledgers.set(subsystem, openLedger(await effectSession(session.projectDir, subsystem, session.deps), registry));
  }
  const report = await reconcileDecisions({ receipts: ledgers.get('custom')!, ledger: subsystem => ledgers.get(subsystem)!,
    verifiers: registry, scopeEndedAt, trustedKeyids, effectSubsystem: session.scope.subsystem });
  return { output: { ...report }, text: decisionReconciliationText(report) };
}
