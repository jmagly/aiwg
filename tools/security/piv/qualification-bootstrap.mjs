// Construct a candidate only from pinned registry tools and measured public describe.
import { join } from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
import { impl, requireCase } from './qualification-api.mjs';
export async function bootstrap(ctx, work) {
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { hardwareHelperArgs } = await impl('effects/hardware-terminal.js');
  const { withHardwareCandidate } = await impl('effects/host-registry/hardware-bootstrap.js');
  const view = await readJevRegistry(); requireCase(view, 'PIV_ADOPTION_REQUIRED');
  const candidates = view.registry.tools.flatMap(tool => view.registry.tools.filter(m => m.path === ctx.modulePath).flatMap(module => {
    try { hardwareHelperArgs(tool, module); return [{ tool, module }]; } catch { return []; }
  }));
  requireCase(candidates.length === 1, 'PIV_PINNED_TOOL_PAIR_REQUIRED');
  const { tool, module } = candidates[0];
  ctx.provider = { id: 'piv-' + ctx.bootstrapProjectId.slice(8), kind: 'hardware', toolRef: tool.id, moduleRef: module.id,
    serial: ctx.options['device-serial'], slot: ctx.options['approval-slot'], protocol: 'aiwg-signer.v1', maxMessageBytes: 1024,
    pinPolicy: 'always', touchPolicy: 'always', interaction: 'required', publicSpkiDer: ctx.measured.publicKey, qualification: null, escrowLocations: [] };
  ctx.tools = { tool, module };
  ctx.report.environment.tools = [tool, module].map(t => ({ name: t.id, version: t.version, digest: t.digest }));
  ctx.project = view.registry.projects.find(p => p.workspace.path === ctx.options.workspace);
  requireCase(ctx.project && ctx.project.id === ctx.bootstrapProjectId && !ctx.project.acceptedRoot && ctx.project.approvalPolicy === 'legacy-bound', 'PIV_FRESH_WORKSPACE_REQUIRED');
  requireCase(!view.registry.providers.some(p => p.id === ctx.provider.id), 'PIV_FRESH_CANDIDATE_REQUIRED');
  const candidate = structuredClone(view.registry); candidate.providers.push(ctx.provider);
  ctx.staging = join(ctx.options['evidence-dir'], 'run-' + Date.now()); mkdirSync(ctx.staging, { mode: 0o700 });
  ctx.providerPath = join(ctx.staging, 'hardware-provider.json');
  writeFileSync(ctx.providerPath, JSON.stringify(ctx.provider), { mode: 0o600, flag: 'wx' });
  await withHardwareCandidate(candidate, ctx.provider, async () => {
    const { prepareRegistration } = await impl('effects/host-registry/registration.js');
    const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
    const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
    const args = parseRegistryArgs(['--workspace', ctx.options.workspace, '--record-kind', 'provider', '--record-file', ctx.providerPath,
      '--expected-registry-digest', view.digest, '--interactive']);
    await authorizeOperation(await prepareRegistration(args), args, ctx.interaction);
    await work();
  }, Date.parse(ctx.report.startedAt));
}
