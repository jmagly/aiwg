import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import type { AdapterObservation, DecisionAdapter, DecisionBinding, DecisionDefinition, DecisionRuleset, DecisionReceiptStore } from '../../../src/decision/types.js';

export const fixture = <T>(name: string): T => JSON.parse(readFileSync(`agentic/code/addons/decision-engine/examples/${name}`, 'utf8')) as T;
export function request(store: DecisionReceiptStore, adapter: DecisionAdapter, invocationId = 'atomic') {
  return {
    ruleset: fixture<DecisionRuleset>('ruleset.json'), binding: fixture<DecisionBinding>('binding-jev.json'),
    definitions: { category: fixture<DecisionDefinition>('decision-category.json'), severity: fixture<DecisionDefinition>('decision-severity.json'), core: fixture<DecisionDefinition>('decision-core_unavailable.json') },
    input: fixture('input.json'), runId: 'run', invocationId, adapters: { jev: adapter }, receiptStore: store,
  };
}
export function adapter(gate?: Promise<void>): DecisionAdapter {
  return {
    id: 'jev', version: '1.0.0',
    capabilities: async () => ({ answerKinds: ['choice', 'ordinal-score', 'truth-probability'], features: ['choice', 'ordinal-score', 'truth-probability'], maxOptions: 255, maxLevels: 10, confidenceProfiles: ['typesafe-distribution-v1', 'typesafe-truth-v1'], executable: true, egress: { mode: 'none' as const } }),
    evaluate: vi.fn(async ({ alias }) => {
      await gate;
      const observation: AdapterObservation = { status: 'success', reason: 'none', value: alias === 'category' ? 'documentation' : alias === 'severity' ? 0.25 : 0.05,
        uncertainty: { source: 'provider', profile: alias === 'core_unavailable' ? 'typesafe-truth-v1' : 'typesafe-distribution-v1', calibration: 'vendor-claimed', confidence: 0.9, distribution: null, calibrationRef: null },
        actualModel: 'model', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.01 }, requestId: 'request' };
      return observation;
    }),
  };
}

