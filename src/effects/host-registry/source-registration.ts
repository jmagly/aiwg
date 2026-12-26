// Public source records enter through the existing authorized registry-last transaction.
import { dirname, join } from 'node:path';
import { readPublicHostContext } from '../../security/trust-host-read.mjs';
import { absolute, onlyFlags, required, type RegistryArgs } from './arguments.js';
import { accountPaths, checkedAncestors, checkedFile, digest } from './files.mjs';
import { parseProtectedJson, canonicalBytes } from './json.mjs';
import { validateRegistry, validateShape } from './schema.mjs';
import { readJevRegistry } from './store.mjs';
import { newPlan, objectDigest, sealOperation, type PreparedOperation } from './operation.js';
import { recheckLoadedOperation } from './proposal-recheck.js';
import { validateSourceQualification } from './source-qualification.js';
import { assertCredentialKeySeparation } from './credential-key-separation.js';
import { assertRoutineKeySeparation } from './strict-key-separation.js';
import { loadApprovalSigner } from '../approval-signer.js';
import { validateTransitRegistration } from './transit-registration.js';
import { transitRegistrationReview, transitRegistrationPreimage } from './transit-registration-review.js';
import { isExportedSource } from '../key-sources.js';
import { matchedProjectTrust } from './live-trust.js';
import { assertArchiveIntact } from './history.js';
import { acceptedPolicyLayers, administrativeReadiness } from './administrative.js';
import { readRegistrationRecord } from './registration-input.js';
import { assertRegistrationTool } from './registration-tools.js';
import type { HostCredentialInput, HostProvider, HostRegistry, HostTool } from './schema-types.js';
const kinds = { provider: ['providers', 'provider'], tool: ['tools', 'tool'], 'credential-input': ['credentialInputs', 'credentialInput'] } as const;
export function sourceRegistrationScope(registry: HostRegistry, projectId: string, providerId?: string) {
  const consumers = registry.projects.filter(row => row.id === projectId || providerId &&
    (Object.values(row.routine).some(binding => binding?.providerRef === providerId) || row.approvals.some(tuple => tuple.providerRef === providerId)))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { affectedProjects: consumers.map(row => ({ projectId: row.id, beforeRecordDigest: objectDigest(row), afterRecordDigest: objectDigest(row),
    categories: ['admin.effect-keys.write'], resources: ['host:effect-key-registry'] })),
    policyPreimages: [...new Map(consumers.flatMap(row => row.ceilingPreimages).map(source => [objectDigest(source), source])).values()] };
}
function qualificationRecord(provider: HostProvider, registry: HostRegistry, value: unknown, projectId: string) {
  let caDigest: string | undefined;
  if (provider.kind === 'vault-kv-v2' || provider.kind === 'transit') {
    const recheck = checkedAncestors(dirname(provider.caFile), accountPaths().account.uid);
    caDigest = digest(checkedFile(provider.caFile, accountPaths().account.uid, 64 * 1024)); recheck();
  }
  if (provider.kind === 'transit') return validateTransitRegistration(provider, registry, value, caDigest!, projectId);
  return validateSourceQualification(provider, registry, value, caDigest);
}
function addGuards(registry: HostRegistry, provider: HostProvider) {
  const guards: HostRegistry['jevRefusals'] = [...provider.escrowLocations.map(location => ({ kind: 'kv-path' as const, ...location }))];
  if ((provider.kind === 'vault-kv-v2' || provider.kind === 'transit') && provider.auth.method === 'approle') {
    guards.push({ kind: 'approle', origin: provider.origin, authMount: provider.auth.mount, role: provider.auth.role });
  }
  if (provider.kind === 'vault-kv-v2') {
    guards.push({ kind: 'kv-path', origin: provider.origin, mount: provider.mount, path: provider.path });
  }
  for (const guard of guards) if (!registry.jevRefusals.some(old => objectDigest(old) === objectDigest(guard))) registry.jevRefusals.push(guard);
}
export function validateSourceRegistration(prepared: PreparedOperation): void {
  const { view, registry, plan, files } = prepared;
  if (!view || plan.registryBefore !== view.digest || plan.operation !== 'register' || !plan.affectedProjects.length || plan.renewal || plan.retirement
    || plan.strictActivation || plan.rebind || plan.acceptForward) throw new Error('SOURCE_REGISTRATION_PLAN_REFUSED');
  if (plan.registryAfter !== digest(canonicalBytes(registry)) || objectDigest(plan.publications) !== objectDigest(files.map(file => ({ path: file.path,
    beforeDigest: file.before ? digest(file.before) : null, afterDigest: file.after ? digest(file.after) : null })))) throw new Error('SOURCE_REGISTRATION_FROZEN_MISMATCH');
  const expected = structuredClone(view.registry); expected.revision++;
  const changed = (Object.values(kinds).map(([collection]) => collection)).filter(collection => objectDigest(expected[collection]) !== objectDigest(registry[collection]));
  if (changed.length !== 1) throw new Error('SOURCE_REGISTRATION_MIXED_RECORDS');
  const collection = changed[0];
  let qualifiedProviderId: string | undefined;
  if (collection === 'providers' && files.length === 1) {
    const changedProviders = registry.providers.filter(p => objectDigest(p) !== objectDigest(expected.providers.find(old => old.id === p.id) ?? null));
    if (changedProviders.length !== 1) throw new Error('SOURCE_QUALIFICATION_DIFF_REFUSED');
    const provider = changedProviders[0], old = expected.providers.find(p => p.id === provider.id);
    qualifiedProviderId = provider.id;
    if (!old || !provider.qualification || !isExportedSource(provider) && !['keychain', 'transit'].includes(provider.kind)) throw new Error('SOURCE_QUALIFICATION_PROVIDER_REQUIRED');
    if (old.kind === 'transit') {
      const caDigest = digest(checkedFile(old.caFile, accountPaths().account.uid, 64 * 1024));
      const preimages = transitRegistrationPreimage(old, view.registry, caDigest);
      if (objectDigest(plan.transitQualification) !== objectDigest(transitRegistrationReview(old, view.registry))
        || preimages.some(before => !plan.inputPreimages.some(input => objectDigest(input) === objectDigest(before)))) throw new Error('TRANSIT_REQUALIFICATION_PLAN_CHANGED');
    } else if (plan.transitQualification) throw new Error('TRANSIT_REQUALIFICATION_PLAN_CHANGED');
    old.qualification = provider.qualification;
    const file = files[0];
    if (file.before !== null || !file.after || file.path !== join(accountPaths().security, 'qualification', provider.qualification.digest.slice(7) + '.json')
      || digest(file.after) !== provider.qualification.digest) throw new Error('SOURCE_QUALIFICATION_PUBLICATION_REFUSED');
    const record = parseProtectedJson(file.after);
    if (!file.after.equals(canonicalBytes(record))) throw new Error('SOURCE_QUALIFICATION_CANONICAL_BYTES_REQUIRED');
    qualificationRecord(provider, registry, record, plan.projectId);
  } else {
    if (files.length || registry[collection].length !== expected[collection].length + 1) throw new Error('SOURCE_REGISTRATION_INSERT_ONLY');
    const added = registry[collection].at(-1)!;
    if (expected[collection].some(old => old.id === added.id)) throw new Error('SOURCE_REGISTRATION_ID_EXISTS');
    (expected[collection] as unknown[]).push(added);
    if (collection === 'tools') assertRegistrationTool(added as HostTool);
    else assertCredentialKeySeparation(registry, added as HostProvider | HostCredentialInput);
    if (collection === 'providers') {
      const provider = added as HostProvider;
      if (!isExportedSource(provider) && !['keychain', 'file', 'transit'].includes(provider.kind)) throw new Error('SOURCE_REGISTRATION_KIND_UNSUPPORTED');
      if (provider.kind === 'file') assertRoutineKeySeparation(registry, provider);
      if (provider.kind === 'keychain' && provider.encoding === 'legacy-auto') throw new Error('LEGACY_AUTO_ADOPT_ONLY');
      if (provider.qualification) throw new Error('REGISTER_QUALIFICATION_SEPARATELY');
      addGuards(expected, provider);
    }
  }
  if (plan.transitQualification && (!qualifiedProviderId || registry.providers.find(p => p.id === qualifiedProviderId)?.kind !== 'transit')) throw new Error('TRANSIT_REQUALIFICATION_PLAN_CHANGED');
  if (objectDigest(expected) !== objectDigest(registry)) throw new Error('SOURCE_REGISTRATION_MIXED_MUTATION');
  const scope = sourceRegistrationScope(view.registry, plan.projectId, qualifiedProviderId);
  if (!scope.affectedProjects.some(row => row.projectId === plan.projectId)
    || objectDigest(plan.affectedProjects) !== objectDigest(scope.affectedProjects) || objectDigest(plan.policyPreimages) !== objectDigest(scope.policyPreimages)
    || plan.categories.join() !== 'admin.effect-keys.write' || plan.resources.join() !== 'host:effect-key-registry') throw new Error('SOURCE_REGISTRATION_AUTHORITY_CHANGED');
  validateRegistry(registry);
}
export async function prepareSourceRegistration(args: RegistryArgs, input?: Buffer): Promise<PreparedOperation> {
  onlyFlags(args, ['workspace', 'record-kind', 'record-file', 'expected-registry-digest', 'interactive', 'grant', 'authorize']);
  if (args.groups.length || args.delegations.length) throw new Error('SOURCE_REGISTRATION_GROUP_REFUSED');
  const context = readPublicHostContext(absolute(args, 'workspace'), true)!;
  const view = await readJevRegistry();
  if (!view || view.digest !== context.digest || view.digest !== required(args, 'expected-registry-digest')) throw new Error('REGISTRY_CAS_CONFLICT');
  const path = absolute(args, 'record-file'), kind = required(args, 'record-kind');
  const bytes = input ?? readRegistrationRecord(args);
  const value = parseProtectedJson(bytes), registry = structuredClone(view.registry); registry.revision++;
  const project = registry.projects.find(p => p.id === context.project.id)!;
  const files: PreparedOperation['files'] = [];
  let qualifiedProviderId: string | undefined;
  if (kind === 'qualification') {
    const id = value && typeof value === 'object' && 'providerId' in value ? value.providerId : null;
    const provider = registry.providers.find(p => p.id === id);
    if (!provider) throw new Error('SOURCE_QUALIFICATION_PROVIDER_REQUIRED');
    qualifiedProviderId = provider.id;
    qualificationRecord(provider, registry, value, project.id);
    const artifact = canonicalBytes(value);
    provider.qualification = { digest: digest(artifact) };
    files.push({ path: join(accountPaths().security, 'qualification', digest(artifact).slice(7) + '.json'), before: null, after: artifact });
  } else {
    if (!Object.hasOwn(kinds, kind)) throw new Error('SOURCE_RECORD_KIND_UNSUPPORTED');
    const [collection, definition] = kinds[kind as keyof typeof kinds];
    const record = validateShape(definition, value);
    if (collection === 'tools') assertRegistrationTool(record as HostTool);
    else assertCredentialKeySeparation(registry, record as HostProvider | HostCredentialInput);
    (registry[collection] as unknown[]).push(record);
    if (collection === 'providers') {
      const provider = record as HostProvider;
      if (!isExportedSource(provider) && !['keychain', 'file', 'transit'].includes(provider.kind)) throw new Error('SOURCE_REGISTRATION_KIND_UNSUPPORTED');
      if (provider.kind === 'file') assertRoutineKeySeparation(registry, provider);
      if (provider.kind === 'keychain' && provider.encoding === 'legacy-auto') throw new Error('LEGACY_AUTO_ADOPT_ONLY');
      if (provider.qualification) throw new Error('REGISTER_QUALIFICATION_SEPARATELY');
      addGuards(registry, provider);
    }
  }
  const plan = newPlan('register', project, view, registry, ''); plan.inputPreimages.push({ path, digest: digest(bytes) });
  if (kind === 'qualification') {
    const old = view.registry.providers.find(p => p.id === qualifiedProviderId)!;
    if (old.kind === 'transit') {
      plan.transitQualification = transitRegistrationReview(old, view.registry);
      plan.inputPreimages.push(...transitRegistrationPreimage(old, view.registry, digest(checkedFile(old.caFile, accountPaths().account.uid, 64 * 1024))));
    }
  }
  Object.assign(plan, sourceRegistrationScope(view.registry, project.id, qualifiedProviderId));
  const prepared: PreparedOperation = { registry, view, project, files, plan, recheck: () => recheckLoadedOperation(prepared) };
  prepared.beforeCommit = () => verifySourceRegistration(prepared);
  sealOperation(prepared); await prepared.recheck(); return prepared;
}
export async function recheckSourceRegistration(prepared: PreparedOperation): Promise<void> {
  validateSourceRegistration(prepared);
  for (const affected of prepared.plan.affectedProjects) {
    const old = prepared.view!.registry.projects.find(p => p.id === affected.projectId)!;
    assertArchiveIntact(old);
    const layers = await acceptedPolicyLayers(old);
    if (old.acceptedRoot) {
      const { root } = matchedProjectTrust(old);
      if ((await administrativeReadiness(old.workspace.path, root, old, prepared.registry, layers)).some(path => !path.usable)) throw new Error('ADMINISTRATIVE_PATH_UNUSABLE');
    } else if (old.adminPolicy === 'grant-required') throw new Error('HOST_ROOT_NOT_ACCEPTED');
  }
}

export async function verifySourceRegistration(prepared: PreparedOperation): Promise<void> {
  await recheckSourceRegistration(prepared);
  for (const provider of prepared.registry.providers.filter(p => !prepared.view!.registry.providers.some(old => old.id === p.id))) {
    if (provider.kind !== 'file') continue;
    const signer = await loadApprovalSigner(provider, prepared.project.workspace.path, prepared.view!.digest, () => recheckSourceRegistration(prepared));
    try { if (signer.publicKey !== provider.publicSpkiDer) throw new Error('HOST_PROVIDER_KEY_MISMATCH'); }
    finally { await signer.dispose(); }
    await recheckSourceRegistration(prepared);
  }
}
