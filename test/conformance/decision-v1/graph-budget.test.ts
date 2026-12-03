import { describe, expect, it } from 'vitest';
import { GraphBudgetLedger } from '../../../src/decision/graph-budget.js';
import { planDecisionGraph, type DecisionGraph } from '../../../src/decision/graph.js';
const pin = { id: 'artifact', version: 'v1', digest: `sha256:${'a'.repeat(64)}` as const };
const hash = `sha256:${'b'.repeat(64)}` as const;
const budget = { attempts: 3, deadlineMs: 20, tokens: 10, costMicros: 10, fanOut: 1, beamWidth: 1, depth: 2, concurrency: 1 };
const graph: DecisionGraph = { schemaVersion: 'decision-graph/v1', id: 'ledger', entry: 'a', terminals: ['b'],
  nodes: ['a', 'b'].map((id, stage) => ({ id, stage, subject: 'case', target: 'jev', model: 'm', egress: 'local',
    stateDigest: hash, definition: pin, binding: pin, input: stage ? ['in'] : [], output: ['out'] })),
  edges: [{ from: 'a', to: 'b', source: 'out', destination: 'in' }], budget,
  stageBudgets: [{ stage: 1, limits: { ...budget, attempts: 1, tokens: 2, deadlineMs: 5 } }],
};
const plan = planDecisionGraph(graph, new Set([pin.digest]));
describe('DAG pre-dispatch reservation with fake clock', () => {
  it.each(['attempts', 'tokens', 'costMicros'] as const)('rejects a %s overrun with time remaining and cancels further dispatch', field => {
    const ledger = new GraphBudgetLedger(graph, plan, [], () => 0);
    const estimate = { attempts: 1, tokens: 1, costMicros: 1 };
    const settle = ledger.reserve(0, estimate);
    expect(() => settle({ ...estimate, [field]: 2 })).toThrow(/usage exceeded reservation/);
    expect(() => ledger.reserve(0, estimate)).toThrow(/cancelled/);
  });
  it('DAG-019 enforces minimum caller ceiling and concurrent stage capacity', () => {
    let now = 0;
    const ledger = new GraphBudgetLedger(graph, plan, [{ tokens: 3 }], () => now);
    const settle = ledger.reserve(0, { attempts: 1, tokens: 2, costMicros: 2 });
    expect(() => ledger.reserve(0, { attempts: 1, tokens: 1, costMicros: 1 })).toThrow(/concurrency/);
    now = 2; settle({ attempts: 1, tokens: 1, costMicros: 1 });
    expect(() => ledger.reserve(1, { attempts: 1, tokens: 3, costMicros: 1 })).toThrow(/budget/);
    const finish = ledger.reserve(1, { attempts: 1, tokens: 2, costMicros: 1 });
    now = 4; finish({ attempts: 1, tokens: 2, costMicros: 1 });
    expect(() => ledger.reserve(1, { attempts: 1, tokens: 1, costMicros: 1 })).toThrow(/budget/);
  });
  it('DAG-020 cancels on cost overrun and limits per-stage/total fake-clock deadlines', () => {
    let now = 0;
    const ledger = new GraphBudgetLedger(graph, plan, [], () => now);
    const settle = ledger.reserve(1, { attempts: 1, tokens: 1, costMicros: 1 });
    now = 6;
    expect(() => settle({ attempts: 1, tokens: 1, costMicros: 1 })).toThrow(/reservation/);
    expect(() => ledger.reserve(0, { attempts: 1, tokens: 1, costMicros: 1 })).toThrow(/cancelled/);
    const next = new GraphBudgetLedger(graph, plan, [], () => now);
    now = 30;
    expect(() => next.reserve(0, { attempts: 1, tokens: 1, costMicros: 1 })).toThrow(/deadline/);
  });
  it('DAG-021 claims a native group atomically from one clock snapshot', () => {
    const wider = { ...graph, budget: { ...graph.budget, concurrency: 2 } };
    const widerPlan = planDecisionGraph(wider, new Set([pin.digest]));
    let tick = 0;
    const ledger = new GraphBudgetLedger(wider, widerPlan, [], () => tick += 7);
    const finish = ledger.reserveBatch(0, [
      { attempts: 1, tokens: 1, costMicros: 1 }, { attempts: 1, tokens: 1, costMicros: 1 },
    ]);
    expect(finish).toHaveLength(2);
    // Both reservations exist before dispatch even if a later clock read expires.
    expect(() => ledger.reserve(0, { attempts: 1, tokens: 1, costMicros: 1 })).toThrow();
  });
  it('DAG-043 rejects invalid estimates and untrusted plan changes before dispatch', () => {
    const ledger = new GraphBudgetLedger(graph, plan, [], () => 0);
    expect(() => ledger.reserve(0, { attempts: 1, tokens: -1, costMicros: 1 })).toThrow(/estimate/);
    // A fixed budget clock keeps admission and settlement independent of CI load.
    expect(() => new GraphBudgetLedger(graph, { ...plan, edges: [] }, [], () => 0)).toThrow(/mismatch/);
    ledger.cancel();
    expect(() => ledger.reserve(0, { attempts: 1, tokens: 1, costMicros: 1 })).toThrow(/cancelled/);
  });
});
