/** Offline extension of the D17-MF runner. No collector, credential or network entry points. */
import { readFile, writeFile } from 'node:fs/promises';
import { sourceDigests } from './d17-multifact.mjs';
import { heldoutDigest } from '../../src/decision/heldout/contract.ts';
import { prepareRenderingAblation, renderingShortcutAudit, D17_RENDERING_RULES } from '../../src/decision/ensemble-study/rendering-ablation.ts';
import { summarizeRenderingAblation } from '../../src/decision/ensemble-study/rendering-ablation-score.ts';
import { d17MultifactPlan, D17MF_BUDGET } from '../../src/decision/ensemble-study/multifact-study.ts';

export async function prepareRendering(seed) {
  const pins = await sourceDigests();
  return prepareRenderingAblation(seed, heldoutDigest(pins), pins);
}
export async function renderingDryRun(seed) {
  const prepared = await prepareRendering(seed);
  // Sizing inputs only, deliberately no approval template for an unregistered draft generator.
  const approval = { model: 'jev-1.13.0', budget: { ...D17MF_BUDGET }, region: 'offline-planning', credentialRef: 'offline-planning',
    priceBound: { inputUsdPerMTok: 0.042, outputUsdPerMTok: 0, perRequestUsd: 0,
      evidenceReferences: ['https://www.eesel.ai/blog/typesafe-jev-pricing', 'https://www.mindstudio.ai/blog/jev-pricing-cost-per-token',
        'roctinam/aiwg#2613 comment 153093'], approvalReference: null } };
  const plan = await d17MultifactPlan(prepared, approval);
  const audit = renderingShortcutAudit(prepared);
  return { draft: true, status: D17_RENDERING_RULES.status, providerCalls: 0, collectionReady: false,
    reason: 'offline draft generator is not registered for paid collection; review, approved fresh pins/seed and current ledger floors required',
    developmentRequests: 108, testRequests: 5580, ...plan, audit,
    corpusDigest: heldoutDigest(prepared.corpus), preregistrationDigest: heldoutDigest(prepared.preregistration),
    sourcePinsDigest: heldoutDigest(prepared.analysis.sourceDigests), dispatchOrderDigest: prepared.analysis.dispatchOrderDigest,
    cost: { priceSource: approval.priceBound.evidenceReferences, priceStatus: 'historical D17 attestation; not fetched or current-verified',
      rateUsdPerMTok: 0.042, reservationFloorUsdPerMTok: 0.10,
      expectedAtHistoricalRateUsd: (plan.reservedTokens / 2 - plan.firstAttempts * prepared.preregistration.outputAndHiddenTokenAllowance) * 0.042 / 1e6,
      expectedReservationUsd: plan.reservedUsdMicros / 2 / 1e6,
      worstReservationUsd: plan.reservedUsdMicros / 1e6,
      assumption: 'expected=no retries; worst=one terminal retry per row; serialized UTF-8 projection plus overhead, per-attempt USD micros rounded up; output free, no request fee',
      budget: approval.budget, withinFresh80PercentCap: plan.maximumAttempts <= 12800 && plan.reservedTokens <= 24000000 && plan.reservedUsdMicros <= 4000000,
      priorStudyAndProgramSpend: 'unknown; operator must attest current D17 USD8/program USD48 floors before any approval' } };
}
export async function runRenderingMode(mode, args) {
  if (mode === '--ablation-dry-run' && args.length === 1) return renderingDryRun(args[0]);
  if (mode === '--ablation-synthetic-summary' && args.length === 2) {
    const config = JSON.parse(await readFile(args[0], 'utf8'));
    if (!config || Object.keys(config).sort().join(',') !== 'outcomes,seed' || !Array.isArray(config.outcomes)) throw new Error('synthetic summary config');
    const summary = { ...summarizeRenderingAblation(await prepareRendering(config.seed), config.outcomes), evidence: 'synthetic-only; no study result' };
    await writeFile(args[1], JSON.stringify(summary, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return { providerCalls: 0, syntheticOnly: true, summaryDigest: heldoutDigest(summary) };
  }
  throw new Error('ablation usage');
}
