import { liveGateBinding } from '../../../src/decision/live-gates.js';
import type { ContextLiveApproval } from '../../../src/decision/context-live-qualification.js';
import type { EgressLiveApproval } from '../../../src/decision/egress-live-qualification.js';
import type { DagLiveApproval } from '../../../src/decision/graph-live-qualification.js';

export const budgetScenarios = ['calls', 'tokens', 'usd', 'clock', 'per-pattern', 'unknown-usage', 'over-usage'] as const;
export function budgetTrace(constructors: {
  context: typeof import('../../../src/decision/context-live-qualification.js').ContextLiveBudget;
  egress: typeof import('../../../src/decision/egress-live-qualification.js').EgressLiveBudget;
  dag: typeof import('../../../src/decision/graph-live-qualification.js').DagLiveBudget;
}, scenario: string, bound = false) {
  let clock = 0;
  const limits = { calls: scenario === 'calls' ? 5 : 100, tokens: scenario === 'tokens' ? 20_000 : 1_000_000,
    usd: scenario === 'usd' ? 0.002 : 2, wallClockMs: 1000 };
  const budget = { ...limits, requests: limits.calls };
  const pattern = scenario === 'per-pattern' ? { ...limits, calls: 2 } : limits;
  const binding = (runner: 'tv12' | 'egress' | 'dag') => bound ? liveGateBinding(runner, { source: 'synthetic-budget-fixture' },
    { perRequestTokens: 4000, reservationMicros: 400, ...(runner === 'tv12' ? { maximumMarginBps: 1000 } : {}) }) : undefined;
  const context = new constructors.context({ budget, perRequestBound: { totalTokens: 4000, usd: 0.0004 } } as ContextLiveApproval, 0, () => clock, binding('tv12'));
  const egress = new constructors.egress({ budget, priceBound: { inputUsdPerMillionTokens: 0.042,
    outputUsdPerMillionTokens: 0, perRequestUsd: null } } as EgressLiveApproval, 0, () => clock, binding('egress'));
  const dag = new constructors.dag({ budget: { ...limits, perPattern: pattern },
    priceBound: { inputUsdPerMTok: 0.042, outputUsdPerMTok: 0 } } as DagLiveApproval, 4000, 0.8, 0, () => clock, binding('dag'));
  const traces: Record<string, unknown[]> = { context: [], egress: [], dag: [] };
  for (let i = 0; i < 8; i++) {
    if (scenario === 'clock' && i === 3) clock = 800;
    for (const [name, ledger] of Object.entries({ context, egress })) {
      try { ledger.reserve(); traces[name]!.push({ requests: ledger.requests, tokens: ledger.tokens, usd: ledger.usd }); }
      catch (error) { traces[name]!.push({ stopped: (error as Error).message, requests: ledger.requests, tokens: ledger.tokens, usd: ledger.usd }); }
    }
    try {
      const settle = dag.reserve('taxonomy-beam');
      // Captured before a hypothetical dispatch: every dimension is already reserved.
      const reserved = { ...dag.total };
      const charged = settle(scenario === 'unknown-usage' ? null : { inputTokens: scenario === 'over-usage' ? 4500 : 608, outputTokens: 0 });
      traces.dag!.push({ reserved, charged, total: { ...dag.total } });
    } catch (error) { traces.dag!.push({ stopped: (error as Error).message, total: { ...dag.total } }); }
  }
  return traces;
}
