// Audit pair, checkpoint and routine signer qualification must never load or dispatch the approval signer.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { impl, passed, requireCase } from './qualification-api.mjs';
import { hash, saveEvidence } from './qualification-evidence.mjs';
export async function routineSeparation(ctx) {
  const { effectSession, openLedger, signerProvider } = await impl('effects/host.js');
  const { recordIntent, reconcileEffect } = await impl('effects/ledger.js');
  const { writeCheckpoint } = await impl('effects/checkpoint.js');
  const { signVerifiedBytes } = await impl('effects/keys.js');
  const { createVerifierRegistry } = await impl('effects/verifiers/registry.js');
  const { fileDigestVerifier } = await impl('effects/verifiers/file.js');
  const { observeHardware } = await impl('effects/hardware-observation.js');
  const session = await effectSession(ctx.options.workspace, 'custom'), ledger = openLedger(session, createVerifierRegistry([fileDigestVerifier({ root: ctx.options.workspace })]));
  const result = await observeHardware(async () => {
    const begin = performance.now(), data = 'public qualification audit vector', payloadDigest = hash(data);
    const target = 'docs/piv-qualification-' + hash(ctx.staging).slice(7, 23) + '.txt';
    mkdirSync(join(ctx.options.workspace, 'docs'), { recursive: true, mode: 0o700 });
    writeFileSync(join(ctx.options.workspace, target), data, { mode: 0o600, flag: 'wx' });
    const receipt = await recordIntent(ledger, { kind: 'file.digest', target: `file:${target}@${payloadDigest}`, context: { qualification: 'routine' }, payloadDigest });
    const verified = await reconcileEffect(ledger, receipt.effectId, { expected: { digest: payloadDigest } });
    requireCase(verified.result.exitCode === 0 && verified.completed, 'PIV_ROUTINE_AUDIT_FAILED');
    ctx.report.maxAuditPairMs = Math.ceil(performance.now() - begin);
    await writeCheckpoint(ledger);
    const signer = await signerProvider(session).load();
    try { await signVerifiedBytes(signer, Buffer.from('aiwg public routine qualification vector'), signer); }
    finally { await signer.dispose(); }
  });
  ctx.routineCounts = result.counts;
  requireCase(result.counts.approvalLoads === 0 && result.counts.tokenSigns === 0, 'PIV_ROUTINE_APPROVAL_ACTIVITY');
  const counters = saveEvidence(ctx.staging, result.counts);
  ctx.report.vectors.push({ name: 'routine-counters', digest: counters.digest });
  return passed('AUDIT_CHECKPOINT_ROUTINE_QUALIFICATION_LOADS_0_SIGNS_0');
}
