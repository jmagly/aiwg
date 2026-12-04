import { describe, expect, it } from 'vitest';
import { buildDecisionLedgerRecord } from '../../../src/decision/ledger.js';
import type { DecisionAskResult } from '../../../src/decision/ask.js';

const result: DecisionAskResult = {
  schema: 'aiwg-decision-ask/v1', status: 'answered', answer: true,
  confidence: 0.93, fallback: null, reason: 'none', model: 'jev-fixture',
  usage: { inputTokens: 12, outputTokens: 3 }, latencyMs: 0,
};

// Fixed SHA-256 vectors over raw UTF-8, independently computed with Python hashlib.
// Include absent/empty context, whitespace, and distinct Unicode normalization forms.
const vectors = [
  {
    name: 'absent context', question: 'Proceed?', context: undefined,
    questionDigest: '7d2a89fa56032bf20bd4f17f72c81fc49ad0a202dd5c8e563e083fdf24239b4c',
    contextDigest: null,
  },
  {
    name: 'whitespace and empty context', question: ' Proceed?\n', context: '',
    questionDigest: '09b6ce2112af9b70a198ec21573ae9c5db8c003dacac1ed9d491dc9a9e61d63d',
    contextDigest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  },
  {
    name: 'raw Unicode bytes', question: 'é😀', context: 'e\u0301\n',
    questionDigest: '1184d1f608158eea09d297565575892231550c403aaa913008d867a97cfd5c76',
    contextDigest: 'f979a211b00b61497349a7c753652a3d173550a368711a9f9f9845e6383db7cb',
  },
];

describe('decision ledger digest bindings', () => {
  it.each(vectors)('hashes the exact question and context: $name', vector => {
    const record = buildDecisionLedgerRecord({
      question: vector.question, context: vector.context, mode: { kind: 'yes-no' },
    }, result, {
      transport: 'cli', provider: 'fixture', sessionId: 'fixture', projectRoot: '/fixture',
      now: () => Date.UTC(2026, 9, 12), id: () => 'digest-fixture',
    });
    expect(record.questionDigest).toBe(vector.questionDigest);
    expect(record.contextDigest).toBe(vector.contextDigest);
  });
});
