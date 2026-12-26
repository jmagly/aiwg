// Review measured public evidence, then publish only through the existing authorized writer.
import { dirname, join } from 'node:path';
import { release } from 'node:os';
import { importImpl } from '../../_resolve-impl.mjs';
import { refuse } from './input.mjs';
const impl = name => importImpl(import.meta.url, name);
export async function qualifyTransit(options, { interaction = {} } = {}) {
  if (!options.interactive) refuse('TRANSIT_INTERACTIVE_ARGUMENTS_REQUIRED');
  const { terminalConfirm } = await impl('effects/host-registry/terminal.js');
  const { readPublicHostContext } = await impl('security/trust-host-read.mjs');
  const { accountPaths, checkedAncestors, checkedFile, digest } = await impl('effects/host-registry/files.mjs');
  const { runtime } = await impl('effects/host-registry/runtime.mjs');
  const { canonicalBytes } = await impl('effects/host-registry/json.mjs');
  const { objectDigest } = await impl('effects/host-registry/operation.js');
  const { transitResourcesDigest } = await impl('effects/host-registry/transit-qualification.js');
  const { unqualifiedTransitMeasurementProvider } = await impl('effects/registered-transit.js');
  const { measureTransit } = await impl('effects/transit-measurements.js');
  const { assertTransitEnvironment } = await impl('effects/transit-signer.js');
  assertTransitEnvironment();
  const { account } = accountPaths(), directory = options['evidence-dir'];
  const recheckDirectory = checkedAncestors(directory, account.uid, directory);
  if ((runtime.fs.lstatSync(directory).mode & 0o7777) !== 0o700) refuse('TRANSIT_EVIDENCE_DIRECTORY_UNSAFE');
  const view = readPublicHostContext(options.workspace, true);
  if (!view) refuse('TRANSIT_REGISTRY_REQUIRED');
  const provider = view.registry.providers.find(p => p.id === options['provider-ref']);
  if (!provider || provider.kind !== 'transit') refuse('TRANSIT_PROVIDER_REQUIRED');
  if (provider.qualification) refuse('TRANSIT_ALREADY_QUALIFIED');
  const caRecheck = checkedAncestors(dirname(provider.caFile), account.uid);
  const caDigest = digest(checkedFile(provider.caFile, account.uid, 64 * 1024)); caRecheck();
  const candidate = structuredClone(view.registry), project = candidate.projects.find(p => p.id === view.project.id);
  if (project.routine[options.subsystem] || !project.dormantSubsystems.includes(options.subsystem)) refuse('TRANSIT_DORMANT_SUBSYSTEM_REQUIRED');
  project.routine[options.subsystem] = { providerRef: provider.id };
  project.dormantSubsystems = project.dormantSubsystems.filter(s => s !== options.subsystem);
  if (!project.formatFloors.some(f => f.subsystem === options.subsystem)) project.formatFloors.push({
    subsystem: options.subsystem, minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 });
  if (provider.auth.method === 'approle' && provider.auth.secretIdUseBudget < 9) refuse('TRANSIT_AUTH_USE_BUDGET_REQUIRED');
  const save = value => {
    recheckDirectory();
    const bytes = canonicalBytes(value), hash = digest(bytes), path = join(directory, `${hash.slice(7)}.json`);
    try { runtime.fs.writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!checkedFile(path, account.uid, 64 * 1024).equals(bytes)) refuse('TRANSIT_EVIDENCE_CHANGED');
    recheckDirectory(); return { path, digest: hash };
  };
  const recheck = () => {
    recheckDirectory(); caRecheck();
    if (digest(checkedFile(provider.caFile, account.uid, 64 * 1024)) !== caDigest) refuse('TRANSIT_CA_CHANGED');
    if (readPublicHostContext(options.workspace, true)?.digest !== view.digest) refuse('TRANSIT_REGISTRY_CHANGED');
  };
  await terminalConfirm(`Optional advanced transit qualification for ${provider.id}, subsystem ${options.subsystem}.\n`
    + 'Send public test messages, route help, invalid export/version and unrelated metadata reads, and an idempotent exportable=false request.\n'
    + 'Expect ACL 403. Nine sessions consume AppRole uses; borrowed tokens are never revoked. Review the public report before acceptance.', 'qualify-transit', interaction);
  recheck();
  const startedAt = new Date().toISOString(), deadline = Date.now() + 10 * 60 * 1000;
  const session = { projectDir: options.workspace, env: process.env };
  const measured = await measureTransit(measurement => { recheck(); return unqualifiedTransitMeasurementProvider(provider, session, view.digest, { ...measurement, caDigest }); });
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
    providerConfigDigest: objectDigest(configuration), resourcesDigest: transitResourcesDigest(candidate),
    caDigest, runtimeVersion: process.version, kernelVersion: release(),
    clientVersion: 'node-https-v1', serverVersion: measured.serverVersion, budgetMs: measured.budgetMs, measuredMaxMs: measured.measuredMaxMs,
    acceptedAt: new Date().toISOString(), outcomes: measured.outcomes.map(({ id, status, durationMs }) => ({ id, status, durationMs, evidenceDigest: evidence.digest })) };
  caRecheck();
  const saved = save(record);
  const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
  const { prepareRegisteredRecord } = await impl('effects/host-registry/registration-routing.js');
  const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
  const args = parseRegistryArgs(['--workspace', options.workspace, '--record-kind', 'qualification', '--record-file', saved.path,
    '--expected-registry-digest', view.digest, '--interactive']);
  const prepared = await prepareRegisteredRecord(args), original = prepared.recheck;
  prepared.recheck = async () => { assertDeadline(); await original(); };
  await authorizeOperation(prepared, args, interaction);
  return { status: 'completed', exitCode: 0, ...evidence, report, record: saved };
}
