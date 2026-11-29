// Supplies deterministic report fixtures without changing any pre-existing signed vectors.
export function buildDecisionFixtures(): Map<string, unknown> {
  const report = {
    schema: 'aiwg.effect.decision-reconcile.v1', exitCode: 0,
    scope: { tenant: 'local', project: 'example/repo', subsystem: 'custom' }, checkedAt: '2026-10-27T01:00:00Z',
    decisions: [{ effectId: `eff1_${'b'.repeat(51)}a`, receiptEffectId: `eff1_${'a'.repeat(52)}`, decision: 'deny', state: 'denial respected',
      reason: 'no-effect-observed', ageSeconds: 1, events: [], verification: 'absent' }],
    denialCoverage: { status: 'recorded only', records: 1 }, unrecordedEffects: [], failures: [],
  };
  const invalid = structuredClone(report); invalid.decisions[0].state = 'assumed respected';
  const wrongExit = structuredClone(report); wrongExit.decisions[0].state = 'denial violated';
  return new Map([
    ['valid/decision-reconcile.honored.json', report],
    ['invalid/decision-reconcile.unknown-state.json', invalid],
    ['invalid/decision-reconcile.wrong-exit.json', wrongExit],
  ]);
}
