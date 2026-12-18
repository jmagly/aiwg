// Explicit genesis uses already accepted public identity and the ordinary host administrative gate.
import { recheckEnrollment, verifyRoutineSource } from './enrollment.js';
import { effectSession } from '../host.js';
import { selectedProvider } from './selection.js';
import { readPublicHostContext } from '../../security/trust-host-read.mjs';
import { readJevRegistry } from './store.mjs';
import { createGenesisKeyring } from '../keyring.js';
import { publicKeyFingerprint } from '../../security/artifact-trust.js';
import { projectAiwgPath } from '../../config/project-artifacts.js';
import { optionalPublic } from './inventory.js';
import { newPlan, objectDigest, sealOperation, type PreparedOperation } from './operation.js';
import { required, absolute, onlyFlags, type RegistryArgs } from './arguments.js';
export async function prepareInit(args: RegistryArgs): Promise<PreparedOperation> {
  onlyFlags(args, ['workspace', 'expected-registry-digest', 'interactive', 'grant', 'authorize', 'provision']);
  if (args.flags.has('provision')) throw new Error('PROVISIONING_REQUIRES_REGISTERED_MANAGED_SOURCE_PLAN');
  if (args.groups.length !== 1 || [...args.groups[0].flags.keys()].some(flag => flag !== 'expected-keyid')) throw new Error('Supply one --subsystem without provider group fields');
  const workspace = absolute(args, 'workspace'), subsystem = args.groups[0].subsystem;
  const context = readPublicHostContext(workspace, true)!;
  const session = await effectSession(workspace, subsystem);
  const { provider } = await selectedProvider(session, true);
  const pin = args.groups[0].flags.get('expected-keyid');
  if (pin && pin !== `sha256:${publicKeyFingerprint(provider.publicSpkiDer)}`) throw new Error('GENESIS_EXPECTED_KEYID_MISMATCH');
  const view = await readJevRegistry();
  if (!view || view.digest !== context.digest || args.flags.has('expected-registry-digest') && view.digest !== required(args, 'expected-registry-digest')) throw new Error('REGISTRY_CAS_CONFLICT');
  const file = projectAiwgPath(workspace, 'effects', subsystem, 'keyring.json');
  if (optionalPublic(file)) throw new Error('GENESIS_ALREADY_EXISTS: never replace a ledger keyring');
  const ring = createGenesisKeyring(session.scope, { keyid: `sha256:${publicKeyFingerprint(provider.publicSpkiDer)}`, publicKey: provider.publicSpkiDer }, new Date().toISOString());
  const registry = structuredClone(view.registry); registry.revision++;
  const project = registry.projects.find(p => p.id === context.project.id)!;
  const plan = newPlan('init', project, view, registry, objectDigest(ring));
  const prepared: PreparedOperation = { registry, plan, project, view, files: [{ path: file, before: null, after: Buffer.from(JSON.stringify(ring, null, 2) + '\n') }],
    recheck: async () => { if (optionalPublic(file)) throw new Error('GENESIS_PREIMAGE_CONFLICT'); await recheckEnrollment(prepared); },
    beforeCommit: () => verifyRoutineSource(provider, session) };
  sealOperation(prepared); return prepared;
}
export async function verifyInitSource(prepared: PreparedOperation): Promise<void> {
  const candidates = Object.entries(prepared.project.routine).filter(([subsystem]) => prepared.files.some(file => file.path === projectAiwgPath(prepared.project.workspace.path, 'effects', subsystem, 'keyring.json') && file.before === null && file.after !== null));
  if (candidates.length !== 1) throw new Error('GENESIS_CANDIDATE_REQUIRED');
  const [subsystem, binding] = candidates[0];
  const provider = prepared.registry.providers.find(provider => provider.id === binding!.providerRef);
  if (!provider) throw new Error('REGISTERED_ROUTINE_SOURCE_REQUIRED');
  const session = await effectSession(prepared.project.workspace.path, subsystem as 'review' | 'job' | 'delivery' | 'custom');
  await verifyRoutineSource(provider, session);
}
