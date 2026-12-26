// Reuse one physical approval identity across abandoned attempts and qualified re-runs.
import { impl, requireCase } from './qualification-api.mjs';
export async function selectCandidate(ctx, registry) {
  const { hardwareHelperArgs } = await impl('effects/hardware-terminal.js');
  const matches = registry.providers.filter(p => p.kind === 'hardware' && p.serial === ctx.options['device-serial']
    && p.slot === ctx.options['approval-slot'] && p.publicSpkiDer === ctx.measured.publicKey);
  requireCase(matches.length <= 1, 'PIV_CANDIDATE_RECOVERY_REQUIRED');
  // This runner has terminal consent only: refuse before bootstrap can invalidate a grant-governed consumer.
  requireCase(!matches.length || !registry.projects.some(p => p.adminPolicy === 'grant-required'
    && (Object.values(p.routine).some(r => r?.providerRef === matches[0].id)
      || p.approvals.some(a => a.providerRef === matches[0].id))), 'PIV_ADMINISTRATIVE_GRANT_REQUIRED');
  const pairs = registry.tools.flatMap(tool => registry.tools.filter(m => m.path === ctx.modulePath).flatMap(module => {
    try { hardwareHelperArgs(tool, module); return [{ tool, module }]; } catch { return []; }
  }));
  const compatible = matches.length ? pairs.filter(p => p.tool.id === matches[0].toolRef && p.module.id === matches[0].moduleRef) : pairs;
  requireCase(compatible.length === 1, matches.length ? 'PIV_CANDIDATE_RECOVERY_REQUIRED' : 'PIV_PINNED_TOOL_PAIR_REQUIRED');
  const { tool, module } = compatible[0];
  const provider = matches[0] ?? { id: 'piv-' + ctx.bootstrapProjectId.slice(8), kind: 'hardware', toolRef: tool.id, moduleRef: module.id,
    serial: ctx.options['device-serial'], slot: ctx.options['approval-slot'], protocol: 'aiwg-signer.v1', maxMessageBytes: 1024,
    pinPolicy: 'always', touchPolicy: 'always', interaction: 'required', publicSpkiDer: ctx.measured.publicKey, qualification: null, escrowLocations: [] };
  requireCase(!registry.projects.some(p => Object.values(p.routine).some(r => r?.providerRef === provider.id)
    || !provider.qualification && p.id !== ctx.bootstrapProjectId && [...p.approvals, ...p.retiredApprovals].some(a => a.providerRef === provider.id)),
  'PIV_CANDIDATE_RECOVERY_REQUIRED');
  return { provider: structuredClone(provider), tool, module, existing: matches.length === 1 };
}
