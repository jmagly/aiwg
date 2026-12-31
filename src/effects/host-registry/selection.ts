import { assertHardwareRelease } from './hardware-release.js';
import { capturePreparationContext, assertCaptureProviderAllowed } from '../../policy/authorization-prepare-context.js';
import { rebindArgv } from './rebind-remediation.js';
import { shellCommand } from './arguments.js';
import { maintenanceContext } from './trust-maintenance.js';
import { currentRenewalAuthority } from './renewal-signing.js';
import { parsePublicTrustState } from './trust-state.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
// Project settings only assert an exact host binding; credentials are read solely from protected records.
import { resolve } from 'node:path';
import type { SecretStore } from '../../auth/credential-store.js';
import { readPublicHostContext } from '../../security/trust-host-read.mjs';
import { publicKeyFingerprint, sha256, canonicalJson } from '../../security/artifact-trust.js';
import { projectControlPath } from '../../config/project-artifacts.js';
import { accountPaths, checkedAncestors, checkedFile } from './files.mjs';
import { signingPreflight } from './environment.mjs';
import { adoptionArgv, upgradeText, optionalPublic, publicRing } from './inventory.js';
import { acceptedPolicyLayers } from './administrative.js';
import { assertArchiveIntact } from './history.js';
import { LedgerSigningKey, parseLedgerPrivateKey, assertSigningNotAborted, type LedgerSigner } from '../keys.js';
import { EffectLedgerError } from '../errors.js';
import type { Session } from '../host.js';
import type { HostProject, HostProvider } from './schema-types.js';
import { registeredProcessTool } from './process-qualification.js';
import { registeredProcessProvider } from '../registered-process.js';
import { registeredTransitProvider } from '../registered-transit.js';
import { assertTransitEnvironment } from '../transit-signer.js';
import { registeredTransitCa } from './transit-qualification.js';
import { isExportedSource } from '../key-sources.js';
import { registeredKeySource } from '../registered-key-sources.js';
import { assertSourceQualification } from './source-qualification.js';
import { assertCredentialKeySeparation } from './credential-key-separation.js';
import { loadRegisteredNativeKey } from '../registered-native.js';
const conflict = (reason: string) => new EffectLedgerError('integrity', reason, reason);
export async function selectedProvider(session: Session, allowNoRing = false): Promise<{ provider: HostProvider; generation: string; project: HostProject; providers: readonly HostProvider[] }> {
  assertCaptureProviderAllowed();
  signingPreflight(session.env);
  const prospective = capturePreparationContext(session.projectDir);
  const maintenance = maintenanceContext(session.projectDir);
  let context;
  try { context = prospective ?? maintenance ?? readPublicHostContext(session.projectDir); } catch (error) {
    const argv = rebindArgv(session);
    if (argv) throw new EffectLedgerError('integrity', (error as Error).message + '\nNext: ' + shellCommand(argv), 'host-rebind-required');
    throw error;
  }
  if (!context) {
    const argv = rebindArgv(session);
    if (argv) throw new EffectLedgerError('usage', 'HOST_PROJECT_REBIND_REQUIRED\nNext: ' + shellCommand(argv), 'host-rebind-required');
    throw new EffectLedgerError('usage', upgradeText(await adoptionArgv(session)), 'host-adoption-required');
  }
  const { project, registry } = context;
  if (session.scope.tenant !== project.tenant || session.scope.project !== project.project) throw conflict('HOST_PROJECT_SCOPE_CHANGED');
  const binding = project.routine[session.scope.subsystem];
  if (!binding) throw new EffectLedgerError('usage', `SUBSYSTEM_NOT_ENROLLED: select a registered routine source through the ordinary host gate, then initialize the new ledger. Inspect with: ${shellCommand(['aiwg', 'effect', 'keys', 'inspect', '--workspace', session.projectDir, '--format', 'json'])}`, 'host-subsystem-not-enrolled');
  const provider = registry.providers.find(p => p.id === binding.providerRef);
  if (!provider) throw conflict('HOST_PROVIDER_MISSING');
  if (provider.kind === 'keychain') assertCredentialKeySeparation(registry, provider);
  if (provider.kind === 'hardware') throw conflict('HARDWARE_APPROVAL_LANE_REQUIRED');
  if (['transit', 'vault-kv-v2', 'onepassword', 'bitwarden'].includes(provider.kind)) assertTransitEnvironment(session.env);
  const assertion = session.config.keyProvider;
  const selectorConflict = () => new EffectLedgerError('integrity', 'HOST_SELECTOR_REBIND_REQUIRED\nNext: ' + shellCommand(rebindArgv(session) ?? []), 'HOST_SELECTOR_REBIND_REQUIRED');
  if (maintenance?.material.plan.operation === 'rebind') { /* Frozen validation already proves each source/candidate config diff. */ }
  else if (assertion?.type === 'registered') {
    if (assertion.ref !== binding.providerRef || Object.keys(assertion).some(key => !['type', 'ref'].includes(key))) throw selectorConflict();
  } else if (assertion) {
    const selector = assertion.type === 'file' ? { kind: 'file', path: resolve(session.projectDir, assertion.path ?? '') }
      : { kind: 'keychain', service: assertion.service ?? 'effects.aiwg.io', account: session.account };
    if (canonicalJson(selector) !== canonicalJson(binding.legacySelector)) throw selectorConflict();
  }
  assertArchiveIntact(project);
  // Enrollment already revalidates the candidate/old live pair; use that candidate only for unsigned preparation.
  if (project.acceptedRoot && !prospective) {
    const rootFile = projectControlPath(session.projectDir, 'security/artifact-trust-root.json');
    const stateFile = projectControlPath(session.projectDir, 'security/artifact-trust-state.json');
    const maintenance = maintenanceContext(session.projectDir);
    const bytes = maintenance?.rootBytes ?? optionalPublic(rootFile), stateBytes = maintenance?.stateBytes ?? optionalPublic(stateFile);
    if (!bytes || !stateBytes || sha256(bytes) !== project.acceptedRoot.rootSha256) throw conflict('HOST_ROOT_MISMATCH');
    const boot = bootstrapCurrentTrustRoot(bytes, project.acceptedRoot.rootSha256, 'accepted');
    const state = parsePublicTrustState(stateBytes);
    if (boot.root.signed.version !== project.acceptedRoot.version || state.rootSha256 !== sha256(bytes) || state.rootVersion !== project.acceptedRoot.version
      || project.acceptedStateDigest && project.acceptedStateDigest !== `sha256:${sha256(stateBytes)}`
      || Date.parse(state.trustedTime) > Date.now()) throw conflict('HOST_ROOT_MISMATCH');
  }
  const renewal = await currentRenewalAuthority(session.projectDir);
  for (const layer of await acceptedPolicyLayers(project)) if (layer.policy && (!layer.policy.enabled || !renewal && (Date.parse(layer.policy.reviewedAt) > Date.now()
    || Date.now() >= Date.parse(layer.policy.expiresAt) || Date.now() - Date.parse(layer.policy.reviewedAt) >= layer.policy.maxAgeSeconds * 1000))) throw conflict('HOST_POLICY_REVIEW_REQUIRED');
  if ((capturePreparationContext(session.projectDir) ?? maintenanceContext(session.projectDir) ?? readPublicHostContext(session.projectDir, true))!.digest !== context.digest) throw conflict('HOST_REGISTRY_CHANGED');
  if (isExportedSource(provider) || provider.kind === 'keychain' && provider.encoding !== 'legacy-auto') assertSourceQualification(provider, registry);
  if (!['file', 'keychain', 'transit', 'plugin'].includes(provider.kind) && !isExportedSource(provider)) throw new Error('HOST_PROVIDER_NOT_IMPLEMENTED');
  if (provider.kind === 'transit') registeredTransitCa(provider, registry);
  if (provider.kind === 'plugin') registeredProcessTool(provider, registry);
  if (!allowNoRing && !publicRing(session)) throw new EffectLedgerError('usage', `EXPLICIT_INIT_REQUIRED: ${shellCommand(['aiwg', 'effect', 'keys', 'init', '--workspace', session.projectDir, '--subsystem', session.scope.subsystem, '--expected-keyid', `sha256:${publicKeyFingerprint(provider.publicSpkiDer)}`, '--expected-registry-digest', context.digest, '--interactive'])}`, 'host-init-required');
  return { provider, generation: context.digest, project, providers: registry.providers };
}
export function registeredStore(session: Session, role: 'current' | 'next', deferRingCheck = false): SecretStore {
  const unavailable = async (): Promise<never> => { signingPreflight(session.env); throw new EffectLedgerError('usage', 'Registered signing keys change only through the reviewed host enroll/rebind/init plan', 'host-key-mutation-required'); };
  return { metadata: { provider: 'file', location: 'host-registered signing source' }, saveSecret: unavailable, deleteSecret: unavailable,
    async loadSecret() {
      if (role !== 'current') return unavailable();
      const selected = await selectedProvider(session, deferRingCheck);
      const provider = selected.provider;
      if (provider.kind !== 'file') throw new Error('Use the registered signing provider for an opaque/native source');
      checkedAncestors(resolve(provider.path, '..'), accountPaths().account.uid);
      const bytes = checkedFile(provider.path, accountPaths().account.uid, 16384);
      const secret = bytes.toString('utf8');
      if (new LedgerSigningKey(parseLedgerPrivateKey(secret)).publicKey !== provider.publicSpkiDer) throw conflict('HOST_PROVIDER_KEY_MISMATCH');
      const after = await selectedProvider(session, deferRingCheck);
      if (after.generation !== selected.generation || after.provider.id !== provider.id) throw conflict('HOST_REGISTRY_CHANGED');
      return secret;
    } };
}
export function registeredKeyProvider(session: Session) {
  let loaded: { generation: string; providerId: string; publicKey: string } | undefined;
  return { name: 'host-registered', async preflight() {
    const selected = await selectedProvider(session);
    if (loaded && (selected.generation !== loaded.generation || selected.provider.id !== loaded.providerId || selected.provider.publicSpkiDer !== loaded.publicKey)) throw conflict('HOST_REGISTRY_CHANGED');
  }, async load({ signal }: { signal?: AbortSignal } = {}): Promise<LedgerSigner> {
    assertSigningNotAborted(signal);
    // Check the backend SPKI before inspecting any ledger keyring. The full
    // existing enrollment/init gate still runs before the handle is returned.
    const selected = await selectedProvider(session, true);
    assertSigningNotAborted(signal);
    if (selected.provider.kind !== 'file' && selected.provider.kind !== 'keychain' && selected.provider.kind !== 'transit' && selected.provider.kind !== 'plugin' && !isExportedSource(selected.provider)) throw new Error('not implemented in this part: asynchronous opaque routine signer integration');
    let key: LedgerSigner | undefined;
    try {
    key = selected.provider.kind === 'file'
      ? new LedgerSigningKey(parseLedgerPrivateKey((await registeredStore(session, 'current', true).loadSecret())!))
      : selected.provider.kind === 'keychain' ? await loadRegisteredNativeKey(selected.provider, session, true)
      : selected.provider.kind === 'plugin' ? await registeredProcessProvider(selected.provider, session, selected.generation).load({ signal })
      : isExportedSource(selected.provider) ? await registeredKeySource(selected.provider, session, selected.generation).load({ signal })
      : await registeredTransitProvider(selected.provider as Extract<HostProvider, { kind: 'transit' }>, session, selected.generation).load({ signal });
    assertSigningNotAborted(signal);
    if (`sha256:${publicKeyFingerprint(key.publicKey)}` !== `sha256:${publicKeyFingerprint(selected.provider.publicSpkiDer)}`) throw conflict('HOST_PROVIDER_KEY_MISMATCH');
    if ((await selectedProvider(session)).generation !== selected.generation) throw conflict('HOST_REGISTRY_CHANGED');
    const ring = publicRing(session)!;
    if (ring.key.keyid !== key.keyid || ring.key.publicKey !== key.publicKey) throw conflict('HOST_PROVIDER_KEY_MISMATCH');
    assertSigningNotAborted(signal);
    loaded = { generation: selected.generation, providerId: selected.provider.id, publicKey: key.publicKey };
    return key;
    } catch (error) { await key?.dispose(); throw error; }
  } };
}

// Approval dispatch validates qualification without loading a provider or prompting for PIN.
export async function selectedApprovalProvider(provider: HostProvider, registry: import('./schema-types.js').HostRegistry): Promise<void> {
  if (!registry.providers.some(p => canonicalJson(p) === canonicalJson(provider))) throw conflict('HOST_REGISTRY_CHANGED');
  if (provider.kind === 'keychain') assertCredentialKeySeparation(registry, provider);
  if (provider.kind === 'hardware') {
    assertHardwareRelease(provider, registry);
    const { registeredHardwareTools } = await import('./hardware-qualification.js');
    registeredHardwareTools(provider, registry);
  } else if (provider.kind !== 'file') throw conflict('APPROVAL_SOURCE_UNSUPPORTED');
}
