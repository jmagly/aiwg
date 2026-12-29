// Review measured public evidence, then publish only through the existing authorized writer.
import { dirname } from 'node:path';
import { release } from 'node:os';
import { importImpl } from '../../_resolve-impl.mjs';
import { refuse } from './input.mjs';
import { transitConsumers, transitHandoff } from './handoff.mjs';
import { transitEvidence } from './evidence.mjs';
const impl = name => importImpl(import.meta.url, name);
export async function qualifyTransit(options, { interaction = {} } = {}) {
  if (!options.interactive) refuse('TRANSIT_INTERACTIVE_ARGUMENTS_REQUIRED');
  const { terminalConfirm } = await impl('effects/host-registry/terminal.js');
  const { readPublicHostContext } = await impl('security/trust-host-read.mjs');
  const { accountPaths, checkedAncestors, checkedFile, digest } = await impl('effects/host-registry/files.mjs');
  const { objectDigest } = await impl('effects/host-registry/operation.js');
  const { transitResourcesDigest, assertTransitMeasurementAllowed } = await impl('effects/host-registry/transit-qualification.js');
  const { transitRegistrationPreimage } = await impl('effects/host-registry/transit-registration-review.js');
  const { transitBindings } = await impl('effects/host-registry/transit-resources.js');
  const { unqualifiedTransitMeasurementProvider } = await impl('effects/registered-transit.js');
  const { assertTransitCredentialKeySeparation } = await impl('effects/host-registry/transit-credential-separation.js');
  const { sourceRegistrationScope } = await impl('effects/host-registry/source-registration.js');
  const { measureTransit } = await impl('effects/transit-measurements.js');
  const { assertTransitEnvironment } = await impl('effects/transit-signer.js');
  const { signingPreflight } = await impl('effects/host-registry/environment.mjs');
  assertTransitEnvironment();
  signingPreflight(process.env, true);
  const { account } = accountPaths();
  const { save, recheck: recheckDirectory } = await transitEvidence(options['evidence-dir']);
  const view = readPublicHostContext(options.workspace, true);
  if (!view) refuse('TRANSIT_REGISTRY_REQUIRED');
  const provider = view.registry.providers.find(p => p.id === options['provider-ref']);
  if (!provider || provider.kind !== 'transit') refuse('TRANSIT_PROVIDER_REQUIRED');
  assertTransitCredentialKeySeparation(view.registry, provider);
  const caRecheck = checkedAncestors(dirname(provider.caFile), account.uid);
  const caDigest = digest(checkedFile(provider.caFile, account.uid, 64 * 1024)); caRecheck();
  assertTransitMeasurementAllowed(provider, view.registry, caDigest);
  const priorEvidence = transitRegistrationPreimage(provider, view.registry, caDigest);
  const action = provider.qualification ? 'requalification' : 'qualification', bindings = transitBindings(view.registry, provider);
  const candidate = structuredClone(view.registry), project = candidate.projects.find(p => p.id === view.project.id);
  if (!bindings.length) {
    if (project.routine[options.subsystem] || !project.dormantSubsystems.includes(options.subsystem)) refuse('TRANSIT_DORMANT_SUBSYSTEM_REQUIRED');
    project.routine[options.subsystem] = { providerRef: provider.id };
    project.dormantSubsystems = project.dormantSubsystems.filter(s => s !== options.subsystem);
    if (!project.formatFloors.some(f => f.subsystem === options.subsystem)) project.formatFloors.push({
      subsystem: options.subsystem, minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 });
  } else if (project.routine[options.subsystem]?.providerRef !== provider.id) refuse('TRANSIT_BOUND_SUBSYSTEM_REQUIRED');
  const scope = sourceRegistrationScope(view.registry, project.id, provider.id);
  const grantRequired = transitConsumers(view.registry, scope).some(p => p.adminPolicy === 'grant-required');
  if (provider.auth.method === 'approle' && provider.auth.secretIdUseBudget < 9) refuse('TRANSIT_AUTH_USE_BUDGET_REQUIRED');
  const recheck = () => {
    recheckDirectory(); caRecheck();
    if (JSON.stringify(transitRegistrationPreimage(provider, view.registry, caDigest)) !== JSON.stringify(priorEvidence)) refuse('TRANSIT_PRIOR_QUALIFICATION_CHANGED');
    if (digest(checkedFile(provider.caFile, account.uid, 64 * 1024)) !== caDigest) refuse('TRANSIT_CA_CHANGED');
    if (readPublicHostContext(options.workspace, true)?.digest !== view.digest) refuse('TRANSIT_REGISTRY_CHANGED');
  };
  await terminalConfirm(`Optional advanced transit ${action} for ${provider.id}, subsystem ${options.subsystem}.\n`
    + `Bound projects/subsystems: ${bindings.map(b => `${b.projectId}/${b.subsystem}`).join(', ') || 'none'}.\n`
    + (grantRequired ? 'Grant-required: measure and save only; not yet registered. Use the printed register command with your grant.\n' : '')
    + 'Send public test messages, route help, invalid export/version and unrelated metadata reads, and an idempotent exportable=false request.\n'
    + 'Expect ACL 403. Nine sessions consume AppRole uses; borrowed tokens are never revoked. Review the public report before acceptance.', 'qualify-transit', interaction);
  recheck();
  const startedAt = new Date().toISOString(), deadline = Date.now() + 10 * 60 * 1000;
  const session = { projectDir: options.workspace, env: process.env };
  const abort = new AbortController(), interrupt = () => abort.abort();
  process.once('SIGINT', interrupt);
  let measured;
  try {
    measured = await measureTransit(measurement => { recheck(); return unqualifiedTransitMeasurementProvider(provider, session, view.digest, { ...measurement, caDigest }); }, { signal: abort.signal });
  } finally { process.removeListener('SIGINT', interrupt); }
  recheck();
  const report = { operator: options.operator, providerId: provider.id, subsystem: options.subsystem, startedAt,
    endedAt: new Date().toISOString(), acceptanceDeadline: new Date(deadline).toISOString(), ...measured };
  const evidence = save(report);
  if (measured.outcomes.some(outcome => outcome.status !== 'passed')) return { status: 'failed', exitCode: 1, ...evidence, report };
  await terminalConfirm(`${JSON.stringify(report, null, 2)}\nEvidence: ${evidence.path} (${evidence.digest})\n`
    + `Accept by ${new Date(deadline).toISOString()}. Acceptance is an operator decision, not independent attestation.`, 'accept-qualification', interaction);
  const assertDeadline = () => { if (Date.now() >= deadline) refuse('TRANSIT_ACCEPTANCE_WINDOW_EXPIRED'); };
  assertDeadline(); recheck();
  const { qualification: _qualification, ...configuration } = provider;
  const record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'transit', providerId: provider.id,
    providerConfigDigest: objectDigest(configuration), resourcesDigest: transitResourcesDigest(candidate, provider),
    caDigest, runtimeVersion: process.version, kernelVersion: release(),
    clientVersion: 'node-https-v1', serverVersion: measured.serverVersion, budgetMs: measured.budgetMs, measuredMaxMs: measured.measuredMaxMs,
    acceptedAt: new Date().toISOString(), outcomes: measured.outcomes.map(({ id, status, durationMs }) => ({ id, status, durationMs, evidenceDigest: evidence.digest })) };
  caRecheck();
  const saved = save(record);
  let handoff = {};
  try {
    const { parseRegistryArgs, shellCommand } = await impl('effects/host-registry/arguments.js');
    const { prepareRegisteredRecord } = await impl('effects/host-registry/registration-routing.js');
    const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
    const registration = ['--workspace', options.workspace, '--record-kind', 'qualification', '--record-file', saved.path, '--expected-registry-digest', view.digest];
    handoff = transitHandoff(view.registry, scope, options.workspace, registration, shellCommand);
    if (grantRequired) return { status: 'not-yet-registered', exitCode: 0, ...evidence, report, record: saved, ...handoff };
    const args = parseRegistryArgs([...registration, '--interactive']);
    const prepared = await prepareRegisteredRecord(args), original = prepared.recheck;
    prepared.recheck = async () => { assertDeadline(); await original(); };
    await authorizeOperation(prepared, args, interaction);
  } catch (error) { error.savedRecord = saved; Object.assign(error, handoff); throw error; }
  return { status: 'completed', exitCode: 0, ...evidence, report, record: saved };
}
