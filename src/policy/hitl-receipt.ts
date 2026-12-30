import { auditOperationSignal } from '../effects/key-source-operation.js';
import { withRenewalAction } from '../effects/host-registry/renewal-signing.js';
import { withReceiptIssuance } from '../effects/receipt-clock.js';
import { protectedRenewal } from './renewal-authority.js';
// Records a credential-free decision artifact through existing effect intent/reconcile receipts.
import { ensurePrivateDirectory, matchesPrivateFile, publishExclusive } from '../storage/protected-files.js';
import { dirname, join } from 'node:path';
import { projectAiwgWritePath, resolveProjectAiwgDirForWrite } from '../config/project-artifacts.js';
import { recordIntent, reconcileEffect, type EffectLedger } from '../effects/ledger.js';
import { payloadDigest } from '../effects/identity.js';
import { assertDigestOnly } from '../effects/redaction.js';
import { fileDigestVerifier } from '../effects/verifiers/file.js';
import { createVerifierRegistry } from '../effects/verifiers/registry.js';
import { hitlDigest, resolveHitlAuthorization, validHitlAction } from './hitl.js';
import { HITL_CATEGORIES, HITL_ENVIRONMENTS, type HitlContext } from './hitl-types.js';
import { assertDecisionEffectBinding, type DecisionEffectBinding } from '../effects/decision-binding.js';
import { validHitlReceipt } from './hitl-validation.js';
import { refreshDurableAuthorization } from './hitl-durable-store.js';

/** Resolve again at receipt time. A preview result supplied by an agent is never trusted. */
export async function recordHitlAuthorization(ledger: EffectLedger, action: unknown, context: HitlContext, decisionEffect?: DecisionEffectBinding) {
  if (validHitlAction(action) && action.policyRenewal) return withRenewalAction(ledger.projectDir, action, () => withReceiptIssuance(ledger, at => recordReceipt(ledger, action, { ...context, now: at }, decisionEffect)));
  return recordReceipt(ledger, action, context, decisionEffect);
}
async function recordReceipt(ledger: EffectLedger, action: unknown, context: HitlContext, decisionEffect?: DecisionEffectBinding) {
  await ledger.signingPreflight();
  if (validHitlAction(action)) protectedRenewal(action, context.layers, context.now);
  if (decisionEffect !== undefined) assertDecisionEffectBinding(decisionEffect);
  context = await refreshDurableAuthorization(ledger, context);
  const resolution = resolveHitlAuthorization(action, context);
  const receipt = {
    ...(decisionEffect === undefined ? {} : { decisionEffect }),
    kind: 'hitl-authorization', evaluatedAtDigest: hitlDigest(context.now),
    sessionGrantDigest: hitlDigest(context.sessionAuthorization ?? null), ...resolution,
    // Arbitrary user strings become digests, including paths, repo identity and profile names.
    matchedProfile: resolution.matchedProfile ? hitlDigest(resolution.matchedProfile) : null,
    // Diagnostic grant IDs may be arbitrary strings; only verified grant links are stored verbatim.
    ...(resolution.nearestGrant ? { nearestGrant: { ...resolution.nearestGrant, grantId: hitlDigest(resolution.nearestGrant.grantId) },
      reason: 'durable-grant-scope-mismatch' } : {}),
    action: validHitlAction(action) ? {
      category: HITL_CATEGORIES.find(category => category === action.category) ?? 'restricted',
      descriptorDigest: hitlDigest(action), categoryDigest: hitlDigest(action.category),
      ...(action.actor === undefined ? {} : { actorDigest: hitlDigest(action.actor) }),
      ...(action.inputDigest === undefined ? {} : { inputDigest: action.inputDigest }),
      reversible: action.reversible, impact: action.impact,
    } : { descriptorDigest: hitlDigest(action) },
    scope: validHitlAction(action) ? {
      environmentClass: HITL_ENVIRONMENTS.find(environment => environment === action.environment) ?? 'restricted',
      repoDigest: hitlDigest(action.repo), environmentDigest: hitlDigest(action.environment),
      resourceDigests: action.resources.map(hitlDigest),
    } : null,
    origins: context.layers.map(layer => ({ sourceDigest: hitlDigest(layer.source), policyDigest: hitlDigest(layer.policy ?? null) })),
  };
  if (!validHitlReceipt(receipt)) throw new Error('Invalid HITL receipt');
  assertDigestOnly(receipt);
  const bytes = JSON.stringify(receipt) + '\n';
  const digest = payloadDigest(bytes);
  const root = resolveProjectAiwgDirForWrite(ledger.projectDir);
  const relativePath = join('effects', 'authorization', `${digest.slice(7)}.json`);
  const file = projectAiwgWritePath(ledger.projectDir, relativePath);
  await ensurePrivateDirectory(dirname(file), 'HITL receipt directory must be private');
  const signal = auditOperationSignal();
  signal?.throwIfAborted();
  if (!await publishExclusive(dirname(file), file, bytes, 'hitl-receipt', signal) && !await matchesPrivateFile(file, bytes)) {
    throw new Error('HITL receipt identity conflict');
  }
  signal?.throwIfAborted();
  const intent = await recordIntent(ledger, {
    kind: 'file.digest', target: `file:${file}@${digest}`, payloadDigest: digest,
    context: { policyVersion: resolution.policyVersion, decision: resolution.decision, provenance: resolution.provenance, receiptDigest: digest },
  });
  const reconciled = await reconcileEffect(ledger, intent.effectId, {
    verifiers: createVerifierRegistry([fileDigestVerifier({ root })]),
  });
  return { resolution, file, intent, reconciled };
}
