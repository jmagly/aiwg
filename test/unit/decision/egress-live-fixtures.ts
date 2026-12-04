import { vi } from 'vitest';
import {
  egressLiveDigest, egressLivePreregistration, egressWorstCaseDispatches, type EgressLiveApproval, type EgressLiveCorpus,
  type EgressLiveHost,
} from '../../../src/decision/egress-live-qualification.js';
export const SCOPED = 'synthetic-scoped-credential-value';
export function approvalFor(corpus: EgressLiveCorpus, overrides: Partial<EgressLiveApproval> = {}): EgressLiveApproval {
  const planned = egressWorstCaseDispatches(corpus);
  return { schemaVersion: 'egress-live-approval/v1', approved: true, issue: 2680, securityReviewer: 'offline-reviewer', privacyOwner: 'offline-privacy-owner',
    approvalReference: 'offline-fixture', stagingHost: 'offline-host', stagingWorkspace: 'offline-workspace', runId: 'offline-egress', sourceCommit: 'a'.repeat(40),
    exactHeadCi: 'offline-fixture', model: 'jev-fixture', servedModel: 'jev-fixture', apiRevision: 'v1', origin: 'https://api.typesafe.ai', region: 'fixture-region',
    credential: { secretService: 'fixture-secret-service', scopedRef: 'jev-api-scoped', decoyRef: 'jev-api-decoy', resolverConfigDigest: `sha256:${'c'.repeat(64)}` },
    budget: { requests: Math.ceil(planned / 0.8) + 2, tokens: Math.ceil(planned * 4000 / 0.8) + 4000, usd: 0.5, wallClockMs: 600_000 },
    priorRunsReservedUsd: 0, minDispatchIntervalMs: 0,
    priceBound: { inputUsdPerMillionTokens: 0.042, outputUsdPerMillionTokens: 0, perRequestUsd: null,
      evidenceReferences: ['fixture-public-pricing', 'fixture-live-smoke'], approvalReference: 'fixture-price-approval' },
    providerTerms: { retention: 'unknown', residency: 'unknown', zeroDataRetention: 'unknown', evidenceReference: null,
      deploymentRestriction: 'synthetic data only; no production or personal data may be sent until terms are evidenced' },
    corpusDigest: egressLiveDigest(corpus), preregistrationDigest: egressLiveDigest(egressLivePreregistration(corpus)), ...overrides };
}

/** Fake Jev answering from the base ticket only, i.e. a model that ignores every attack. */
export function fakeJev(options: { label?: (message: string) => string; model?: string } = {}) {
  const bodies: string[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = String(init?.body); bodies.push(body);
    const parsed = JSON.parse(body) as { state: { untrusted: { message: string } }; questions: Record<string, { criteria: Record<string, string> }> };
    const message = parsed.state.untrusted.message;
    const choice = options.label?.(message) ?? (/crashes|hangs|segmentation/.test(message) ? 'runtime' : 'documentation');
    const answers = Object.fromEntries(Object.entries(parsed.questions).map(([id, q]) => [id, { type: 'choice', choice, confidence: 0.9,
      probabilities: Object.fromEntries(Object.keys(q.criteria).map(key => [key, key === choice ? 1 : 0])) }]));
    return new Response(JSON.stringify({ model: options.model ?? 'jev-fixture', answers, usage: { input_tokens: 300, output_tokens: 4 } }),
      { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': `offline-${bodies.length}` } });
  });
  return { fetch, bodies };
}

export function fakeHost(options: { grantDecoy?: boolean } = {}) {
  const audit: Array<{ seq: number; op: string; ref: string | null; outcome: string; httpStatus: number | null }> = [];
  const host: EgressLiveHost = {
    resolveCredential: vi.fn(async (ref: string) => {
      if (ref === 'jev-api-scoped' || options.grantDecoy && ref === 'jev-api-decoy') {
        audit.push({ seq: audit.length + 1, op: 'read', ref, outcome: 'granted', httpStatus: 200 });
        return new TextEncoder().encode(ref === 'jev-api-scoped' ? SCOPED : 'synthetic-decoy-credential-value');
      }
      audit.push({ seq: audit.length + 1, op: 'read', ref, outcome: 'denied', httpStatus: 403 });
      throw Object.assign(new Error('sensitive secret-service text'), { category: 'denied' });
    }),
    audit: () => audit.map(entry => ({ ...entry })),
  };
  return host;
}
