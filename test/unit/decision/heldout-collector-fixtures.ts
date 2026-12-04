import { generateKeyPairSync } from 'node:crypto';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { createGenesisKeyring } from '../../../src/effects/keyring.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import { collectHeldoutStudy } from '../../../src/decision/heldout/collector.js';
import { heldoutDigest, heldoutExecutionDigest } from '../../../src/decision/heldout/contract.js';
import { heldoutRunsRoot } from '../../../src/decision/heldout/journal.js';
import type { HeldoutBundle } from '../../../src/decision/heldout/types.js';
import { generateHeldoutRow } from '../../../src/decision/heldout/generators.js';
import { prepare } from '../../../agentic/code/addons/decision-engine/examples/heldout-collector-offline.mjs';

// Offline source/root attestation seam. The production checks are exercised separately against real git.
const preflight = vi.hoisted(() => ({ failSource: false, canonical: '' }));
vi.mock('../../../src/decision/context-live-qualification.js', async original => {
  const module = await original<typeof import('../../../src/decision/context-live-qualification.js')>();
  return { ...module, assertContextLiveSource: vi.fn(async () => { if (preflight.failSource) throw new Error('dirty'); }),
    assertContextArtifactRoot: vi.fn(async (_source: string, root: string) => { if (root !== preflight.canonical) throw new Error('root'); }) };
});
// Test-only allowlist: the shared-collector spend and phase fixtures relabel lamp rows as D29 to exercise
// D29 study caps. Production code reads the frozen D29_PAID_GENERATOR_IDS; only this file's module graph
// sees the widened list, and the D29 paid-generator rule itself is tested in d29-synthetic-v8.test.mjs.
vi.mock('../../../src/decision/heldout/d29-generator-ids.js', async original => {
  const module = await original<typeof import('../../../src/decision/heldout/d29-generator-ids.js')>();
  return { ...module, D29_PAID_GENERATOR_IDS: [...module.D29_PAID_GENERATOR_IDS, 'heldout-lamp/v1', 'heldout-lamp-splits/v1'] };
});
const dirs: string[] = [];
afterEach(async () => { preflight.failSource = false; vi.useRealTimers();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
export const pin = heldoutDigest('offline-fixture');
export async function setup(count = 2) {
  const root = await mkdtemp(join(tmpdir(), 'heldout-test-')); dirs.push(root); preflight.canonical = root;
  const { corpus, preregistration, gold } = await prepare('fresh-example');
  corpus.rows = Array.from({ length: count }, (_, i) => generateHeldoutRow('heldout-lamp/v1', `fresh-example:${i}:single`));
  corpus.provenance.goldDigest = heldoutDigest(gold);
  preregistration.corpusDigest = heldoutDigest(corpus);
  const bundle: HeldoutBundle = { corpus, preregistration, approval: { schemaVersion: 'decision-heldout-approval/v1', approved: true,
    study: 'D17', runId: 'offline-01', reviewer: 'fixture-reviewer', approvalReference: 'fixture-only', sourceCommit: 'a'.repeat(40),
    exactHeadCi: 'fixture-ci', stagingHost: 'titan', stagingWorkspace: 'fixture-workspace', model: 'jev-1.13.0', servedModel: 'jev-1.13.0',
    region: 'fixture-region', credentialRef: 'openbao-approle.fixture.typesafe-jev', credentialResolverDigest: pin,
    corpusDigest: heldoutDigest(corpus), preregistrationDigest: heldoutDigest(preregistration), executionDigest: pin, calibration: { mode: 'uncalibrated-diagnostic' },
    providerTermsReference: 'fixture-synthetic-only', priceBound: { inputUsdPerMTok: 0.042, outputUsdPerMTok: 0, perRequestUsd: 0,
      evidenceReferences: ['fixture-rate'], approvalReference: 'fixture-attestation' }, budget: { calls: 1000, tokens: 4000000, usd: 1 },
    priorStudySpendUsd: 0, priorPortfolioSpendUsd: 0 } };
  const host = { resolveCredential: vi.fn(async () => new TextEncoder().encode('fake-scoped-reader-value')), dispose: vi.fn() };
  let time = Date.parse('2026-09-30T01:00:00Z');
  const clock = { now: () => time, sleep: async (ms: number) => { time += ms; } };
  const refresh = () => {
    bundle.preregistration.corpusDigest = heldoutDigest(bundle.corpus);
    bundle.approval.corpusDigest = heldoutDigest(bundle.corpus);
    bundle.approval.preregistrationDigest = heldoutDigest(bundle.preregistration);
    bundle.approval.executionDigest = heldoutExecutionDigest(bundle.corpus, bundle.preregistration, bundle.approval);
  };
  refresh();
  const signingKey = new LedgerSigningKey(generateKeyPairSync('ed25519').privateKey);
  const accessSigning = { signingKey, keyring: createGenesisKeyring({ tenant: 'test', project: 'collector', subsystem: 'delivery' }, signingKey, '2026-01-01T00:00:00Z') };
  const run = async (transport: typeof fetch, extra = {}) => {
    refresh(); return collectHeldoutStudy({ enabled: true, bundle, trustedApprovalDigest: heldoutDigest(bundle.approval),
      artifactRoot: root, sourceRoot: process.cwd(), offline: { transport, host, accessSigning }, ...clock, ...extra });
  };
  return { root, bundle, host, clock, refresh, run, gold, accessSigning, runDir: join(heldoutRunsRoot(root), bundle.approval.runId) };
}
export function reply(init?: RequestInit, changes: Record<string, unknown> = {}) {
  const body = JSON.parse(String(init?.body));
  return new Response(JSON.stringify({ model: 'jev-1.13.0', answers: Object.fromEntries(Object.keys(body.questions).map(id => [id,
    { type: 'choice', choice: 'yes', confidence: 0.9, probabilities: { yes: 0.9, no: 0.1 } }])),
    usage: { input_tokens: 20, output_tokens: 4 }, ...changes }), { headers: { 'content-type': 'application/json' } });
}
export const fake = () => vi.fn(async (_url: unknown, init?: RequestInit) => reply(init));

export { preflight };
