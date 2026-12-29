// Scope an existing physical approval identity, registering only genuinely new candidates.
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { guardQualificationWrite } from './qualification-plan.mjs';
import { impl, requireCase } from './qualification-api.mjs';
import { selectCandidate } from './qualification-candidate.mjs';
import { recordBootstrapProgress } from './qualification-recovery.mjs';
export async function bootstrap(ctx, work) {
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { withHardwareCandidate } = await impl('effects/host-registry/hardware-bootstrap.js');
  const view = await readJevRegistry(); requireCase(view, 'PIV_ADOPTION_REQUIRED');
  const { provider, tool, module, existing } = await selectCandidate(ctx, view.registry);
  ctx.provider = provider; ctx.tools = { tool, module };
  ctx.report.environment.tools = [tool, module].map(t => ({ name: t.id, version: t.version, digest: t.digest }));
  ctx.project = view.registry.projects.find(p => p.workspace.path === ctx.options.workspace);
  requireCase(ctx.project && ctx.project.id === ctx.bootstrapProjectId
    && (ctx.ownership || !ctx.project.acceptedRoot && ctx.project.approvalPolicy === 'legacy-bound'), 'PIV_FRESH_WORKSPACE_REQUIRED');
  const candidate = structuredClone(view.registry);
  if (!existing) {
    requireCase(!candidate.providers.some(p => p.id === provider.id), 'PIV_FRESH_CANDIDATE_REQUIRED');
    candidate.providers.push(provider);
  }
  ctx.report.device.serial = provider.serial;
  ctx.providerPath = join(ctx.staging, 'hardware-provider.json');
  writeFileSync(ctx.providerPath, JSON.stringify(provider), { mode: 0o600, flag: 'wx' });
  await withHardwareCandidate(candidate, provider, async () => {
    if (!existing) {
      const { prepareRegisteredRecord } = await impl('effects/host-registry/registration-routing.js');
      const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
      const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
      const args = parseRegistryArgs(['--workspace', ctx.options.workspace, '--record-kind', 'provider', '--record-file', ctx.providerPath,
        '--expected-registry-digest', view.digest, '--interactive']);
      await authorizeOperation(await guardQualificationWrite(ctx, await prepareRegisteredRecord(args)), args, ctx.interaction);
      recordBootstrapProgress(ctx, { created: 'provider:' + provider.id, registryDigest: (await readJevRegistry()).digest });
    }
    await work();
  }, Date.parse(ctx.report.startedAt), ctx.ownership ? ctx.bootstrapProjectId : undefined);
}
