// Reuse one physical approval identity across abandoned attempts and qualified re-runs.
import { impl, requireCase } from './qualification-api.mjs';
export const canonicalSerial = serial => serial.replace(/^0+(?=\d)/, '');
export function assertGrantFreeCandidate(registry, id) {
  requireCase(!registry.projects.some(p => p.adminPolicy === 'grant-required'
    && (Object.values(p.routine).some(r => r?.providerRef === id)
      || p.approvals.some(a => a.providerRef === id))), 'PIV_ADMINISTRATIVE_GRANT_REQUIRED');
}
export function assertQualificationTarget(ctx, provider) {
  const target = ctx.qualificationTarget;
  requireCase(!target || provider.id === target.id && (provider.qualification?.digest ?? null) === target.qualification, 'PIV_QUALIFICATION_TARGET_CHANGED');
}
export async function selectCandidate(ctx, registry) {
  const { hardwareHelperArgs } = await impl('effects/hardware-terminal.js');
  const matches = registry.providers.filter(p => p.kind === 'hardware' && canonicalSerial(p.serial) === canonicalSerial(ctx.options['device-serial'])
    && p.slot === ctx.options['approval-slot'] && p.publicSpkiDer === ctx.measured.publicKey);
  requireCase(matches.length <= 1, 'PIV_CANDIDATE_RECOVERY_REQUIRED');
  // This runner has terminal consent only: refuse before bootstrap can invalidate a grant-governed consumer.
  if (matches.length) assertGrantFreeCandidate(registry, matches[0].id);
  const pairs = registry.tools.flatMap(tool => registry.tools.filter(m => m.path === ctx.modulePath).flatMap(module => {
    try { hardwareHelperArgs(tool, module); return [{ tool, module }]; } catch { return []; }
  }));
  const compatible = matches.length ? pairs.filter(p => p.tool.id === matches[0].toolRef && p.module.id === matches[0].moduleRef) : pairs;
  requireCase(compatible.length === 1, matches.length ? 'PIV_CANDIDATE_RECOVERY_REQUIRED' : 'PIV_PINNED_TOOL_PAIR_REQUIRED');
  const { tool, module } = compatible[0];
  const provider = matches[0] ?? { id: 'piv-' + ctx.bootstrapProjectId.slice(8), kind: 'hardware', toolRef: tool.id, moduleRef: module.id,
    serial: ctx.options['device-serial'], slot: ctx.options['approval-slot'], protocol: 'aiwg-signer.v1', maxMessageBytes: 1024,
    pinPolicy: 'always', touchPolicy: 'always', interaction: 'required', publicSpkiDer: ctx.measured.publicKey, qualification: null, escrowLocations: [] };
  assertQualificationTarget(ctx, provider);
  requireCase(!registry.projects.some(p => Object.values(p.routine).some(r => r?.providerRef === provider.id)
    || !provider.qualification && p.id !== ctx.bootstrapProjectId && [...p.approvals, ...p.retiredApprovals].some(a => a.providerRef === provider.id)),
  'PIV_CANDIDATE_RECOVERY_REQUIRED');
  return { provider: structuredClone(provider), tool, module, existing: matches.length === 1 };
}
