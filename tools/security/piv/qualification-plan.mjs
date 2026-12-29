// Read-only descriptor validation and account-wide qualification invalidation consent precede every bootstrap write.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { assertGrantFreeCandidate, assertQualificationTarget } from './qualification-candidate.mjs';
import { hash } from './qualification-evidence.mjs';
import { impl, requireCase } from './qualification-api.mjs';
export async function reviewedTools(ctx) {
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { readRegistrationRecord } = await impl('effects/host-registry/registration-input.js');
  const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
  const { validateShape } = await impl('effects/host-registry/schema.mjs');
  const { assertRegistrationTool } = await impl('effects/host-registry/registration-tools.js');
  const { objectDigest } = await impl('effects/host-registry/operation.js');
  const { parseProtectedJson } = await impl('effects/host-registry/json.mjs');
  const view = await readJevRegistry(), tools = structuredClone(view?.registry.tools ?? []);
  ctx.newTools = [];
  for (const name of ['python-tool', 'module-tool']) {
    const path = join(ctx.options['evidence-dir'], name + '.json');
    if (!existsSync(path)) continue;
    const args = parseRegistryArgs(['--record-file', path]);
    const bytes = readRegistrationRecord(args), digest = hash(bytes);
    const record = validateShape('tool', parseProtectedJson(bytes));
    assertRegistrationTool(record);
    const old = tools.find(t => t.id === record.id);
    requireCase(!old || objectDigest(old) === objectDigest(record), 'PIV_TOOL_REPIN_REQUIRED');
    if (!old) { tools.push(record); ctx.newTools.push({ path, record, digest }); }
  }
  ctx.reviewedTools = tools;
  return tools;
}
export async function invalidatedQualifications(before, after) {
  const { hardwareResourcesDigest } = await impl('effects/host-registry/hardware-qualification.js');
  const { transitResourcesDigest } = await impl('effects/host-registry/transit-qualification.js');
  const hardwareChanged = hardwareResourcesDigest(before) !== hardwareResourcesDigest(after);
  let sourceChanged = false;
  if (before.providers.some(p => p.qualification && !['hardware', 'tpm-credential', 'transit'].includes(p.kind))) {
    const { sourceResourcesDigest } = await impl('effects/host-registry/source-resources.js');
    sourceChanged = sourceResourcesDigest(before) !== sourceResourcesDigest(after);
  }
  // Transit measurements bind only the provider's own signing closure (#5110); other sources stay registry-wide.
  const transitChanged = provider => {
    const next = after.providers.find(row => row.id === provider.id);
    return !next || transitResourcesDigest(before, provider) !== transitResourcesDigest(after, next);
  };
  let tpmChanged = false;
  if (before.providers.some(p => p.kind === 'tpm-credential' && p.qualification)) {
    const { sourceResourceManifest } = await impl('effects/host-registry/source-resources.js');
    const { objectDigest } = await impl('effects/host-registry/operation.js');
    tpmChanged = sourceResourceManifest(before).digest !== sourceResourceManifest(after).digest || objectDigest(before.tools) !== objectDigest(after.tools);
  }
  const affected = before.providers.filter(p => p.qualification && (p.kind === 'hardware' ? hardwareChanged : p.kind === 'tpm-credential' ? tpmChanged
    : p.kind === 'transit' ? transitChanged(p) : sourceChanged))
    .map(p => ({ id: p.id, kind: p.kind })).sort((a, b) => a.id.localeCompare(b.id));
  return affected.map(p => ({ ...p, qualification: before.providers.find(row => row.id === p.id).qualification.digest }));
}
export async function invalidationGate(ctx, before, after, candidate) {
  const affected = await invalidatedQualifications(before, after);
  for (const provider of affected) if (provider.kind === 'hardware') assertGrantFreeCandidate(before, provider.id);
  ctx.invalidationConsent = structuredClone(affected);
  if (candidate) ctx.qualificationTarget = Object.freeze({ id: candidate.id, qualification: candidate.qualification?.digest ?? null });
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
  const check = async () => {
    const before = prepared.view?.registry ?? (await impl('effects/host-registry/operation.js')).emptyRegistry();
    if (ctx.qualificationTarget) {
      const provider = before.providers.find(p => p.id === ctx.qualificationTarget.id);
      assertQualificationTarget(ctx, provider ?? { id: ctx.qualificationTarget.id, qualification: null });
      assertGrantFreeCandidate(before, ctx.qualificationTarget.id);
    }
    for (const consent of ctx.invalidationConsent ?? []) {
      if (consent.kind === 'hardware') assertGrantFreeCandidate(before, consent.id);
    }
    await assertInvalidationConsent(ctx, before, prepared.registry);
  };
  await check();
  const recheck = prepared.recheck;
  prepared.recheck = async () => { await check(); await recheck(); };
  return prepared;
}
