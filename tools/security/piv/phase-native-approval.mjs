// One operator-accepted native form must commit exactly one independently signed v3 grant.
import { nativeCapture, grants } from './qualification-native.mjs';
import { impl, passed } from './qualification-api.mjs';
import { hash, saveEvidence } from './qualification-evidence.mjs';
export async function nativeApproval(ctx) {
  const before = await grants(ctx), { observeHardware } = await impl('effects/hardware-observation.js');
  const measured = await observeHardware(() => nativeCapture(ctx, 'approval'));
  ctx.measuredMaxMs = Math.max(ctx.measuredMaxMs ?? 0, measured.counts.maxOperationMs);
  const after = await grants(ctx), fresh = after.entries.filter(e => !before.entries.some(p => p.grant.grantId === e.grant.grantId));
  const counts = await ctx.counts('Successful native approval');
  ctx.report.counts.nativeCaptures += fresh.length; ctx.report.counts.pinPrompts += counts.pinPrompts; ctx.report.counts.touches += counts.touches;
  const counters = saveEvidence(ctx.staging, { nativePrompts: measured.value.prompts, ...counts, ...measured.counts });
  ctx.report.vectors.push({ name: 'native-approval-counters', digest: counters.digest });
  const result = { newGrants: fresh.length, committedGrantIds: fresh.map(e => e.grant.grantId) };
  if (!(measured.value.status === 'recorded' && measured.value.prompts === 1 && fresh.length === 1
    && fresh[0].grant.apiVersion === 'authorization-grant.aiwg.io/v3' && measured.counts.approvalLoads === 1 && measured.counts.tokenSigns === 1
    && counts.pinPrompts === 1 && counts.touches === 1)) return { ...result, status: 'failed', exitCode: 1, reason: 'PIV_NATIVE_ONE_PROOF_REQUIRED' };
  ctx.grant = fresh[0].grant; ctx.report.digests.approval = hash(JSON.stringify(ctx.grant));
  return { ...passed('NATIVE_V3_ONE_PIN_ONE_TOUCH'), ...result };
}
