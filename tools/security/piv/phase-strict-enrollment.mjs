// Activate the real independent hardware tuple and all strict writer floors through the existing transaction.
import { impl, passed, requireCase } from './qualification-api.mjs';
export async function strictEnrollment(ctx) {
  const { prepareEnrollment } = await impl('effects/host-registry/enrollment.js');
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
  const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
  const args = parseRegistryArgs(['--workspace', ctx.options.workspace, '--principal', ctx.principal, '--tier', 'standard',
    '--approval-ref', ctx.provider.id, '--delegation', ctx.delegation, '--enable-strict', '--all-writers-upgraded',
    '--expected-registry-digest', (await readJevRegistry()).digest, '--interactive']);
  const prepared = await prepareEnrollment(args);
  await authorizeOperation(prepared, args, ctx.interaction);
  const view = await readJevRegistry(); ctx.project = view.registry.projects.find(p => p.workspace.path === ctx.options.workspace);
  requireCase(ctx.project.approvalPolicy === 'strict-independent' && ctx.project.formatFloors.every(f => f.minimumGrantVersion === 3), 'PIV_STRICT_FLOORS_MISSING');
  return passed('STRICT_HARDWARE_TUPLE_ENROLLED');
}
