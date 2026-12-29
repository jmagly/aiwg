// Public hardware/tool registration uses the same frozen plan and registry-last writer as enrollment.
import { matchedProjectTrust } from './live-trust.js';
import { assertArchiveIntact } from './history.js';
import { acceptedPolicyLayers, administrativeReadiness } from './administrative.js';
import { projectControlPath } from '../../config/project-artifacts.js';
import { optionalPublic } from './inventory.js';
import { digest } from './files.mjs';
import { readRegistrationRecord } from './registration-input.js';
import { assertRegistrationTool } from './registration-tools.js';
import { parseProtectedJson } from './json.mjs';
import { validateShape, validateRegistry } from './schema.mjs';
import { recheckLoadedOperation } from './proposal-recheck.js';
import { readJevRegistry } from './store.mjs';
import { readPublicHostContext } from '../../security/trust-host-read.mjs';
import { newPlan, objectDigest, sealOperation, type PreparedOperation } from './operation.js';
import { absolute, onlyFlags, required, type RegistryArgs } from './arguments.js';
import { registeredHardwareTools } from './hardware-qualification.js';
import { hardwareQualificationLink as qualificationLink } from './hardware-bootstrap.js';
import { sourceRegistrationScope } from './source-registration.js';
import { processSignerProvider } from '../process-signer.js';
import type { HardwareProvider } from '../process-signer.js';
import type { HostTool } from './schema-types.js';
export async function prepareRegistration(args: RegistryArgs, input?: Buffer): Promise<PreparedOperation> {
  onlyFlags(args, ['workspace', 'record-file', 'record-kind', 'expected-registry-digest', 'interactive', 'authorize', 'grant']);
  if (args.groups.length || args.delegations.length) throw new Error('HARDWARE_APPROVAL_LANE_REQUIRED');
  const workspace = absolute(args, 'workspace'), context = readPublicHostContext(workspace, true)!;
  const view = await readJevRegistry();
  if (!view || view.digest !== context.digest || view.digest !== required(args, 'expected-registry-digest')) throw new Error('REGISTRY_CAS_CONFLICT');
  const kind = required(args, 'record-kind');
  if (!['tool', 'provider'].includes(kind)) throw new Error('PUBLIC_REGISTRATION_KIND_UNSUPPORTED');
  const path = absolute(args, 'record-file'), bytes = input ?? readRegistrationRecord(args), record = parseProtectedJson(bytes);
  validateShape(kind, record);
  const registry = structuredClone(view.registry); registry.revision++;
  let qualificationProviderId: string | undefined;
  if (kind === 'tool') registry.tools.push(record as HostTool);
  else {
    if ((record as HardwareProvider).kind !== 'hardware') throw new Error('PUBLIC_REGISTRATION_KIND_UNSUPPORTED');
    const index = registry.providers.findIndex(p => p.id === (record as HardwareProvider).id);
    if (index >= 0 && qualificationLink(registry.providers[index], record as HardwareProvider, view.registry)) {
      qualificationProviderId = (record as HardwareProvider).id;
      registry.providers[index] = record as HardwareProvider;
    }
    else registry.providers.push(record as HardwareProvider);
  }
  // Shape/semantic validation rejects duplicate/tombstoned IDs, private fields and routine hardware.
  validateRegistry(registry);
  const project = registry.projects.find(project => project.id === context.project.id)!;
  const prepared: PreparedOperation = { view, registry, project, files: [],
    plan: newPlan('register', project, view, registry, objectDigest(record)), recheck: async () => recheckLoadedOperation(prepared) };
  Object.assign(prepared.plan, sourceRegistrationScope(view.registry, project.id, qualificationProviderId));
  prepared.plan.inputPreimages.push({ path, digest: digest(bytes) });
  for (const name of ['artifact-trust-root.json', 'artifact-trust-state.json']) {
    const path = projectControlPath(workspace, `security/${name}`), bytes = optionalPublic(path);
    prepared.plan.inputPreimages.push({ path, digest: bytes ? digest(bytes) : null });
  }
  prepared.beforeCommit = () => verifyRegistrationSource(prepared);
  sealOperation(prepared); await prepared.recheck(); return prepared;
}
export async function recheckRegistration(prepared: PreparedOperation): Promise<void> {
  const { view, registry, files, plan } = prepared;
  if (!view || plan.operation !== 'register' || files.length) throw new Error('REGISTRATION_PLAN_REQUIRED');
  const expected = structuredClone(view.registry); expected.revision++;
  const addedTools = registry.tools.filter(t => !view.registry.tools.some(old => old.id === t.id));
  const addedProviders = registry.providers.filter(p => !view.registry.providers.some(old => old.id === p.id));
  const links = registry.providers.filter(p => view.registry.providers.some(old => old.id === p.id && objectDigest(old) !== objectDigest(p)));
  if (addedTools.length + addedProviders.length + links.length !== 1) throw new Error('ONE_PUBLIC_RECORD_REQUIRED');
  for (const provider of links) {
    const old = view.registry.providers.find(p => p.id === provider.id)!;
    if (!qualificationLink(old, provider, view.registry)) throw new Error('QUALIFICATION_LINK_REFUSED');
    expected.providers[expected.providers.findIndex(p => p.id === provider.id)] = provider;
    registeredHardwareTools(provider as HardwareProvider, registry);
  }
  expected.tools.push(...addedTools); expected.providers.push(...addedProviders);
  if (objectDigest(expected) !== objectDigest(registry)) throw new Error('MIXED_REGISTRATION_REFUSED');
  const scope = sourceRegistrationScope(view.registry, prepared.project.id, links[0]?.id);
  if (objectDigest(plan.affectedProjects) !== objectDigest(scope.affectedProjects)
    || objectDigest(plan.policyPreimages) !== objectDigest(scope.policyPreimages)) throw new Error('REGISTRATION_CONSUMER_CLOSURE_CHANGED');
  validateRegistry(registry);
  for (const affected of plan.affectedProjects) {
    const old = view.registry.projects.find(p => p.id === affected.projectId);
    if (!old) throw new Error('HOST_PROJECT_NOT_ENROLLED');
    assertArchiveIntact(old);
    const layers = await acceptedPolicyLayers(old);
    if (old.acceptedRoot) {
      const { root } = matchedProjectTrust(old);
      if ((await administrativeReadiness(old.workspace.path, root, old, registry, layers)).some(p => !p.usable)) throw new Error('ADMINISTRATIVE_PATH_UNUSABLE');
    } else if (old.adminPolicy === 'grant-required') throw new Error('HOST_ROOT_NOT_ACCEPTED');
  }
  for (const tool of addedTools) assertRegistrationTool(tool);
  for (const provider of addedProviders) {
    if (provider.kind !== 'hardware') throw new Error('PUBLIC_REGISTRATION_KIND_UNSUPPORTED');
    registeredHardwareTools(provider, registry);
  }
}
export async function verifyRegistrationSource(prepared: PreparedOperation): Promise<void> {
  await recheckRegistration(prepared);
  for (const provider of prepared.registry.providers.filter(p => !prepared.view!.registry.providers.some(old => old.id === p.id))) {
    if (provider.kind !== 'hardware') throw new Error('PUBLIC_REGISTRATION_KIND_UNSUPPORTED');
    const { tool, module } = registeredHardwareTools(provider, prepared.registry);
    // describe exports public SPKI only; no signature, PIN or proof is requested by registration.
    const signer = await processSignerProvider(provider, { tool, hardware: { module, lane: 'approval' },
      preflight: () => recheckRegistration(prepared) }).load();
    try { if (signer.publicKey !== provider.publicSpkiDer) throw new Error('HOST_PROVIDER_KEY_MISMATCH'); }
    finally { await signer.dispose(); }
  }
}
