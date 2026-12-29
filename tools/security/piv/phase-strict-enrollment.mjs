// Activate the real independent hardware tuple and all strict writer floors through the existing transaction.
import { guardQualificationWrite } from './qualification-plan.mjs';
import { impl, passed, requireCase } from './qualification-api.mjs';
export async function strictEnrollment(ctx) {
  const { prepareEnrollment } = await impl('effects/host-registry/enrollment.js');
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
  const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
  const current = (await readJevRegistry()).registry.projects.find(p => p.workspace.path === ctx.options.workspace);
  if (ctx.ownership && current?.approvalPolicy === 'strict-independent') {
    requireCase(current.approvals.some(a => a.providerRef === ctx.provider.id && a.principal === ctx.principal
      && a.mode === 'independent' && a.delegationIds.includes(ctx.delegation))
      && current.formatFloors.every(f => f.minimumGrantVersion === 3), 'PIV_STRICT_FLOORS_MISSING');
    const { assertApprovalSource } = await impl('effects/approval-signer.js');
    assertApprovalSource(ctx.provider, (await readJevRegistry()).registry);
    ctx.project = current;
    return passed('STRICT_RUN_OWNED_TUPLE_RECHECKED');
  }
  const args = parseRegistryArgs(['--workspace', ctx.options.workspace, '--principal', ctx.principal, '--tier', 'standard',
    '--approval-ref', ctx.provider.id, '--delegation', ctx.delegation, '--enable-strict', '--all-writers-upgraded',
    '--expected-registry-digest', (await readJevRegistry()).digest, '--interactive']);
  const prepared = await guardQualificationWrite(ctx, await prepareEnrollment(args));
  await authorizeOperation(prepared, args, ctx.interaction);
  const view = await readJevRegistry(); ctx.project = view.registry.projects.find(p => p.workspace.path === ctx.options.workspace);
  requireCase(ctx.project.approvalPolicy === 'strict-independent' && ctx.project.formatFloors.every(f => f.minimumGrantVersion === 3), 'PIV_STRICT_FLOORS_MISSING');
  return passed('STRICT_HARDWARE_TUPLE_ENROLLED');
}
