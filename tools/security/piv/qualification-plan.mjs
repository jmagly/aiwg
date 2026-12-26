// Read-only descriptor validation and account-wide qualification invalidation consent precede every bootstrap write.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { impl, requireCase } from './qualification-api.mjs';
export async function reviewedTools(ctx) {
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { readRegistrationRecord } = await impl('effects/host-registry/registration-input.js');
  const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
  const { validateShape } = await impl('effects/host-registry/schema.mjs');
  const { assertRegistrationTool } = await impl('effects/host-registry/registration-tools.js');
  const { objectDigest } = await impl('effects/host-registry/operation.js');
  const view = await readJevRegistry(), tools = structuredClone(view?.registry.tools ?? []);
  ctx.newTools = [];
  for (const name of ['python-tool', 'module-tool']) {
    const path = join(ctx.options['evidence-dir'], name + '.json');
    if (!existsSync(path)) continue;
    const args = parseRegistryArgs(['--record-file', path]);
    const record = validateShape('tool', JSON.parse(readRegistrationRecord(args).toString()));
    assertRegistrationTool(record);
    const old = tools.find(t => t.id === record.id);
    requireCase(!old || objectDigest(old) === objectDigest(record), 'PIV_TOOL_REPIN_REQUIRED');
    if (!old) { tools.push(record); ctx.newTools.push({ path, record }); }
  }
  ctx.reviewedTools = tools;
  return tools;
}
export async function invalidatedQualifications(before, after) {
  const { hardwareResourcesDigest } = await impl('effects/host-registry/hardware-qualification.js');
  const { transitResourcesDigest } = await impl('effects/host-registry/transit-qualification.js');
  const hardwareChanged = hardwareResourcesDigest(before) !== hardwareResourcesDigest(after);
  const otherChanged = transitResourcesDigest(before) !== transitResourcesDigest(after);
  let tpmChanged = false;
  if (before.providers.some(p => p.kind === 'tpm-credential' && p.qualification)) {
    const { sourceResourceManifest } = await impl('effects/host-registry/source-resources.js');
    const { objectDigest } = await impl('effects/host-registry/operation.js');
    tpmChanged = sourceResourceManifest(before).digest !== sourceResourceManifest(after).digest || objectDigest(before.tools) !== objectDigest(after.tools);
  }
  const affected = before.providers.filter(p => p.qualification && (p.kind === 'hardware' ? hardwareChanged : p.kind === 'tpm-credential' ? tpmChanged : otherChanged))
    .map(p => ({ id: p.id, kind: p.kind })).sort((a, b) => a.id.localeCompare(b.id));
  return affected.map(p => ({ ...p, qualification: before.providers.find(row => row.id === p.id).qualification.digest }));
}
export async function invalidationGate(ctx, before, after) {
  const affected = await invalidatedQualifications(before, after);
  ctx.invalidationConsent = structuredClone(affected);
  ctx.invalidatedProviders = affected.map(({ id, kind }) => ({ id, kind }));
  if (!affected.length) return;
  requireCase(ctx.options.interactive, 'PIV_QUALIFICATION_WOULD_INVALIDATE');
  await ctx.confirm('These planned account-resource writes invalidate existing qualifications. Requalify each affected provider afterwards:\n'
    + affected.map(p => `${p.id} (${p.kind})`).join('\n'), 'invalidate');
}

// The prepared view is CAS-bound by the transaction; races after review fail the existing registry CAS.
export async function assertInvalidationConsent(ctx, before, after) {
  const affected = await invalidatedQualifications(before, after);
  requireCase(affected.every(p => ctx.invalidationConsent?.some(old => old.id === p.id && old.kind === p.kind
    && old.qualification === p.qualification)), 'PIV_INVALIDATION_SET_GREW');
}
export async function guardQualificationWrite(ctx, prepared) {
  const check = () => assertInvalidationConsent(ctx, prepared.view.registry, prepared.registry);
  await check();
  const recheck = prepared.recheck;
  prepared.recheck = async () => { await check(); await recheck(); };
  return prepared;
}
