// Explicitly sign a public 1024-byte vector, then prove 1025 bytes refuses before PIN/sign dispatch.
import { impl, passed, requireCase } from './qualification-api.mjs';
import { saveEvidence } from './qualification-evidence.mjs';
export async function boundaryVectors(ctx) {
  const { processSignerProvider } = await impl('effects/process-signer.js');
  const { signVerifiedBytes } = await impl('effects/keys.js');
  const { observeHardware } = await impl('effects/hardware-observation.js');
  const load = () => processSignerProvider(ctx.provider, { tool: ctx.tools.tool, hardware: { module: ctx.tools.module, lane: 'approval' } }).load();
  await ctx.confirm('Separate explicit boundary operation: sign 1024 PUBLIC bytes. Type the word below first; the PIN prompt and one touch come next.', 'boundary');
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { hardwareCandidateActive } = await impl('effects/host-registry/hardware-bootstrap.js');
  const view = await readJevRegistry();
  requireCase(view && hardwareCandidateActive(ctx.provider, view.registry), 'PIV_CANDIDATE_AUTHORITY_REQUIRED');
  const vector = Buffer.alloc(1024, 42), evidence = saveEvidence(ctx.staging, vector);
  const measured = await observeHardware(async () => {
    const signer = await load(); try { await signVerifiedBytes(signer, vector, signer); } finally { await signer.dispose(); }
  });
  ctx.measuredMaxMs = Math.max(ctx.measuredMaxMs ?? 0, measured.counts.maxOperationMs);
  const counts = await ctx.counts('1024-byte public vector');
  requireCase(measured.counts.tokenSigns === 1 && counts.pinPrompts === 1 && counts.touches === 1, 'PIV_BOUNDARY_ONE_SIGN_REQUIRED');
  const oversize = await observeHardware(async () => {
    const signer = await load(); let refused = false;
    try { await signer.sign(Buffer.alloc(1025)); } catch { refused = true; } finally { await signer.dispose(); }
    return refused;
  });
  requireCase(oversize.value && oversize.counts.tokenSigns === 0 && oversize.counts.failures.includes('MESSAGE_TOO_LARGE'), 'PIV_OVERSIZE_DISPATCHED');
  ctx.report.counts.pinPrompts++; ctx.report.counts.touches++;
  ctx.report.vectors.push({ name: 'raw-1024-bytes', digest: evidence.digest });
  return passed('RAW_1024_VERIFIED_1025_REFUSED_BEFORE_PIN');
}
