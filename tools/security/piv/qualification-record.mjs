// Publish an accepted record only after all required measured phases and the explicit operator review pass.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertQualificationTarget } from './qualification-candidate.mjs';
import { guardQualificationWrite } from './qualification-plan.mjs';
import { impl, requireCase } from './qualification-api.mjs';
import { protectedDirectory, saveEvidence } from './qualification-evidence.mjs';
export async function recordQualification(ctx) {
  const { accountPaths } = await impl('effects/host-registry/files.mjs');
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { objectDigest } = await impl('effects/host-registry/operation.js');
  const { hardwareResourcesDigest, registeredHardwareTools, HARDWARE_QUALIFICATION_OUTCOMES: cases } = await impl('effects/host-registry/hardware-qualification.js');
  const { validateShape } = await impl('effects/host-registry/schema.mjs');
  const { hardwareCaseSatisfied } = await impl('effects/host-registry/hardware-qualification-policy.js');
  requireCase(ctx.report.phases.length === cases.length && cases.every(id => ctx.report.phases.filter(p => p.id === id).length === 1)
    && ctx.report.phases.every(hardwareCaseSatisfied) && ctx.report.unmetCriteria.length === 0, 'PIV_REQUIRED_CASES_INCOMPLETE');
  requireCase(Number.isSafeInteger(ctx.measuredMaxMs) && ctx.measuredMaxMs > 0 && ctx.measuredMaxMs <= 90000, 'PIV_SIGNER_BUDGET_FAILED');
  // The candidate scope is a fixed one-hour bound from run start; acceptance must land inside it, before anything is saved.
  const { hardwareCandidateExpiresAt } = await impl('effects/host-registry/hardware-bootstrap.js');
  const expiresAt = hardwareCandidateExpiresAt();
  requireCase(expiresAt !== null && Date.now() < expiresAt, 'PIV_ACCEPTANCE_WINDOW_EXPIRED');
  const deadline = new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  await ctx.confirm(`Review every public case and counter below. Optional exercises remain explicitly not-run. This is operator acceptance, not attestation or independent review.\nAccept by ${deadline} (one hour after this run started). After that the run cannot be recorded and must be repeated.\n${JSON.stringify(ctx.report, null, 2)}`, 'accept-qualification');
  requireCase(Date.now() < expiresAt, 'PIV_ACCEPTANCE_WINDOW_EXPIRED');
  ctx.report.operatorAccepted = true; ctx.report.endedAt = new Date().toISOString();
  const paths = accountPaths(), directory = join(paths.security, 'qualification');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!ctx.dependencies.account) protectedDirectory(directory, paths.account.uid);
  validateShape('hardwareReport', ctx.report);
  // Export is fallible: finish it before the authorized writer can activate the reference.
  if (!ctx.dependencies.account) protectedDirectory(ctx.options['evidence-dir'], paths.account.uid);
  ctx.exportedEvidence = saveEvidence(ctx.options['evidence-dir'], ctx.report);
  const report = saveEvidence(directory, ctx.report), view = await readJevRegistry();
  if (ctx.qualificationTarget) assertQualificationTarget(ctx, view.registry.providers.find(p => p.id === ctx.provider.id) ?? { id: ctx.provider.id, qualification: null });
  const { qualification: _q, ...configuration } = ctx.provider;
  const record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'hardware', providerId: ctx.provider.id,
    providerConfigDigest: objectDigest(configuration), resourcesDigest: hardwareResourcesDigest(view.registry), runtimeVersion: process.version,
    kernelVersion: ctx.report.environment.kernel, protocol: ctx.provider.protocol, budgetMs: 90000,
    measuredMaxMs: ctx.measuredMaxMs ?? 0, acceptedAt: new Date().toISOString(), device: ctx.report.device, reportDigest: report.digest,
    outcomes: ctx.report.phases.map(p => ({ id: p.id, status: p.status, durationMs: p.durationMs, evidenceDigest: report.digest })) };
  validateShape('hardwareQualification', record);
  const saved = saveEvidence(directory, record);
  ctx.provider.qualification = { digest: saved.digest };
  registeredHardwareTools(ctx.provider, view.registry);
  // Attach only the qualification reference, using the existing public writer and paired transaction.
  const { prepareRegisteredRecord } = await impl('effects/host-registry/registration-routing.js');
  const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
  const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
  const path = join(ctx.staging, 'qualified-provider.json'); writeFileSync(path, JSON.stringify(ctx.provider), { mode: 0o600, flag: 'wx' });
  const args = parseRegistryArgs(['--workspace', ctx.options.workspace, '--record-kind', 'provider', '--record-file', path,
    '--expected-registry-digest', view.digest, '--interactive']);
  await authorizeOperation(await guardQualificationWrite(ctx, await prepareRegisteredRecord(args)), args, ctx.interaction);
  return { ...saved, reportPath: report.path, record };
}
