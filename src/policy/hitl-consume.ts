import { auditOperationSignal } from '../effects/key-source-operation.js';
import { administrativeUseDigest } from './rebind-use.js';
import { withRenewalAction } from '../effects/host-registry/renewal-signing.js';
import { protectedRenewal } from './renewal-authority.js';
// Verifies a persisted HITL receipt against the exact host effect and current authority.
import { notifyBreakGlass } from './break-glass-notifications.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { resolveProjectAiwgDirForWrite } from '../config/project-artifacts.js';
import { lookupEffect, type EffectLedger } from '../effects/ledger.js';
import { payloadDigest } from '../effects/identity.js';
import { fileDigestVerifier } from '../effects/verifiers/file.js';
import { runVerifier } from '../effects/verifiers/registry.js';
import { hitlDigest, resolveHitlAuthorization, validHitlAction } from './hitl.js';
import type { HitlContext, HitlResolution } from './hitl-types.js';
import { loadHitlLayers } from './hitl-config.js';
import { readHitlReceipt } from './hitl-validation.js';
import { ensureLedgerDirectories, withLedgerLock } from '../effects/store.js';
import { recordDurableUse, refreshDurableAuthorization } from './hitl-durable-store.js';

export interface HitlReceiptRef { file: string; effectId: string }

/** Receipt existence is historical evidence; only this fresh comparison authorizes dispatch. */
export async function consumeHitlAuthorization(ledger: EffectLedger, action: unknown, context: HitlContext,
  reference: HitlReceiptRef): Promise<HitlResolution> {
  return withRenewalAction(ledger.projectDir, action, async () => {
  await ledger.signingPreflight();
  await ensureLedgerDirectories(ledger.paths());
  return withLedgerLock(ledger.paths(), 'authorization-index', ledger.lockTimeoutMs,
    () => consumeCurrentAuthorization(ledger, action, context, reference));
  });
}

async function consumeCurrentAuthorization(ledger: EffectLedger, action: unknown, context: HitlContext,
  reference: HitlReceiptRef): Promise<HitlResolution> {
  if (validHitlAction(action) && action.category.startsWith('admin.')) {
    const { acceptedActionLayers } = await import('./accepted-action-layers.js');
    context = { ...context, now: ledger.now(), layers: await acceptedActionLayers(ledger.projectDir, (await loadHitlLayers(ledger.projectDir)).layers) };
  }
  context = await refreshDurableAuthorization(ledger, context);
  const resolution = resolveHitlAuthorization(action, context);
  const refuse = (reason: string): HitlResolution => ({ ...resolution, decision: 'escalate', reason });
  if (!validHitlAction(action)) return refuse('invalid-action-descriptor');
  if (context.durableAuthorization?.failures.length) return resolution;
  const effect = await lookupEffect(ledger, reference.effectId);
  const intent = effect.records.find(record => record.phase === 'intent');
  if (effect.kind !== 'file.digest' || effect.tombstoned || effect.result !== 'present' || !intent
    || effect.target !== `file:${resolve(reference.file)}@${intent.payloadDigest}`) return refuse('approval-unverified');
  const verification = await runVerifier(fileDigestVerifier({ root: resolveProjectAiwgDirForWrite(ledger.projectDir) }), {
    effectId: reference.effectId, scope: ledger.scope, kind: effect.kind, target: effect.target,
    context: {}, payloadDigest: intent.payloadDigest, intentRecordedAt: intent.recordedAt, expected: { digest: intent.payloadDigest },
  });
  if (verification.observation.result !== 'present') return refuse('approval-unverified');
  const bytes = await readFile(reference.file, 'utf8');
  if (payloadDigest(bytes) !== intent.payloadDigest) return refuse('approval-unverified');
  let receipt;
  try { receipt = readHitlReceipt(JSON.parse(bytes)); } catch { return refuse('approval-invalid-receipt'); }
  if (receipt.tier === 'break-glass' && context.durableAuthorization?.receiptUses?.includes(reference.effectId)) return refuse('approval-already-consumed');
  if (receipt.kind !== 'hitl-authorization' || receipt.decision !== 'auto-authorized') return refuse('approval-not-authorized');
  if (action.category === 'repo.edit' && (!receipt.action?.actorDigest || !receipt.action?.inputDigest || !receipt.expiresAt)) {
    return refuse('approval-missing-bindings');
  }
  if (receipt.action?.actorDigest !== (action.actor === undefined ? undefined : hitlDigest(action.actor))) return refuse('approval-actor-mismatch');
  if (receipt.action?.inputDigest !== action.inputDigest) return refuse('approval-input-mismatch');
  if (receipt.action?.descriptorDigest !== hitlDigest(action)) return refuse('approval-descriptor-mismatch');
  const now = Date.parse(context.now);
  if (!Number.isFinite(now)) return refuse('invalid-clock');
  const expiry = receipt.expiresAt === undefined ? NaN : Date.parse(receipt.expiresAt);
  if (!Number.isFinite(expiry) || now >= expiry) return refuse('approval-expired');
  if (action.policyRenewal) {
    try { protectedRenewal(action, context.layers, context.now); } catch { return refuse('invalid-protected-renewal'); }
    if (receipt.evaluatedAtDigest !== hitlDigest(intent.recordedAt) || expiry !== Math.min(Date.parse(intent.recordedAt) + 120_000,
      ...context.durableAuthorization!.grants.filter(g => receipt.authorizationGrants?.some(link => link.effectId === g.effectId)).map(g => Date.parse(g.grant.expiresAt)))
      || Date.parse(resolution.expiresAt ?? '') < expiry) return refuse('renewal-receipt-deadline-mismatch');
    resolution.expiresAt = receipt.expiresAt;
  }
  if (resolution.decision !== 'auto-authorized') return resolution;
  if (receipt.policyVersion !== resolution.policyVersion || receipt.sessionGrantDigest !== hitlDigest(context.sessionAuthorization ?? null)) {
    return refuse('stale-policy-version');
  }
  if (receipt.tier !== (resolution.tier ?? 'standard')) return refuse('approval-tier-mismatch');
  if (JSON.stringify(receipt.authorizationGrants) !== JSON.stringify(resolution.authorizationGrants)) return refuse('approval-grant-mismatch');
  if (receipt.provenance !== resolution.provenance
    || JSON.stringify(receipt.authorizationGrant) !== JSON.stringify(resolution.authorizationGrant)) return refuse('approval-grant-mismatch');
  auditOperationSignal()?.throwIfAborted();
  if (resolution.provenance === 'durable-user') await recordDurableUse(ledger, resolution, reference.effectId, resolution.tier === 'administrative' || resolution.tier === 'break-glass' ? action.inputDigest : undefined, action.category.startsWith('admin.') ? administrativeUseDigest(action) : undefined);
  if (resolution.tier === 'break-glass') {
    await notifyBreakGlass(ledger, context.layers, 'use', resolution.authorizationGrant!.grantId, reference.effectId);
  }
  return resolution;
}
