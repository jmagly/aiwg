// Read only protected host transit inputs; never use Jev namespaces or its resolver.
import { auditOperationRemainingMs } from './key-source-operation.js';
import { dirname } from 'node:path';
import { LinuxSecretServiceStore, MacOsKeychainStore, type CommandRunner } from '../auth/credential-store.js';
import { readPublicHostContext } from '../security/trust-host-read.mjs';
import { canonicalJson } from '../security/artifact-trust.js';
import { maintenanceContext } from './host-registry/trust-maintenance.js';
import { accountPaths, checkedAncestors, checkedFile, digest } from './host-registry/files.mjs';
import { linuxNativeEnvironment, macOsKeychainRead, signingPreflight } from './host-registry/environment.mjs';
import { assertNativeTool } from './host-registry/native-tool.js';
import { runtime } from './host-registry/runtime.mjs';
import { transitSignerProvider, assertTransitEnvironment, type TransitProvider } from './transit-signer.js';
import { assertTransitQualification, assertTransitMeasurementAllowed } from './host-registry/transit-qualification.js';
import { assertTransitCredentialKeySeparation } from './host-registry/transit-credential-separation.js';
import type { HostRegistry } from './host-registry/schema-types.js';
import type { Session } from './host.js';

function registeredTransitClient(provider: TransitProvider, session: Session, generation: string, enrollment?: { registry: HostRegistry; recheck(): Promise<void> }, measurement?: { hooks?: import('./transit-measurement-probes.js').TransitMeasurementHooks; wrongCa?: Buffer; caDigest: string }) {
  const context = () => {
    assertTransitEnvironment(session.env);
    signingPreflight(session.env, true);
    const view = maintenanceContext(session.projectDir) ?? readPublicHostContext(session.projectDir, true);
    if (!view || view.digest !== generation) throw new Error('HOST_REGISTRY_CHANGED');
    if (!view.registry.providers.some(p => p.id === provider.id && canonicalJson(p) === canonicalJson(provider))) throw new Error('HOST_REGISTRY_CHANGED');
    if (provider.auth.method === 'approle') assertTransitCredentialKeySeparation(view.registry, provider);
    return view;
  };
  const readProtected = (path: string, limit: number) => {
    context();
    const { account } = accountPaths();
    const recheck = checkedAncestors(dirname(path), account.uid);
    const bytes = checkedFile(path, account.uid, limit);
    recheck(); context();
    return bytes;
  };
  const readCa = async () => {
    const ca = readProtected(provider.caFile, 64 * 1024);
    if (measurement && digest(ca) !== measurement.caDigest) throw new Error('TRANSIT_CA_CHANGED');
    if (!measurement) assertTransitQualification(provider, enrollment?.registry ?? context().registry, digest(ca));
    return measurement?.wrongCa ?? ca;
  };
  // Fixed, value-free notice codes only; never server text, URLs or credentials.
  const notice = (code: string) => process.emitWarning(`OpenBao transit signer: ${code}`, { code: 'AIWG_TRANSIT_NOTICE' });
  return transitSignerProvider(provider, { env: session.env, readCa, notice, measurement: measurement?.hooks, operationTimeoutMs: auditOperationRemainingMs(), loadTimeoutMs: 2000, signTimeoutMs: 1500,
    preflight: async () => {
      if (measurement) { context(); await readCa(); return; }
      if (enrollment) { await enrollment.recheck(); context(); await readCa(); return; }
      const { selectedProvider } = await import('./host-registry/selection.js');
      const selected = await selectedProvider(session, true);
      if (selected.generation !== generation || selected.provider.id !== provider.id) throw new Error('HOST_REGISTRY_CHANGED');
      await readCa();
    },
    async readInput(ref) {
      const registry = context().registry;
      assertTransitCredentialKeySeparation(registry, provider);
      const input = registry.credentialInputs.find(input => input.id === ref);
      if (!input) throw new Error('HOST_CREDENTIAL_INPUT_MISSING');
      if (input.kind === 'private-file') {
        if (provider.auth.method !== 'token-file' || provider.auth.inputRef !== ref) throw new Error('HOST_CREDENTIAL_INPUT_KIND');
        return readProtected(input.path, 4096).toString('utf8').trim();
      }
      if (provider.auth.method !== 'approle' || ![provider.auth.roleIdRef, provider.auth.secretIdRef].includes(ref)
        || input.service !== 'aiwg.effect-signing.inputs' || input.account !== `input/${input.id}`) throw new Error('HOST_CREDENTIAL_INPUT_KIND');
      const tool = registry.tools.find(tool => tool.id === input.toolRef);
      if (!tool) throw new Error('HOST_CREDENTIAL_INPUT_TOOL');
      assertNativeTool(tool);
      const linux = runtime.platform() === 'linux';
      const profile = linux ? { executable: tool.path, env: linuxNativeEnvironment(session.env), args: null }
        : macOsKeychainRead({ ...input, keychainPath: accountPaths().context.platformPaths.keychain });
      const run: CommandRunner = async (_command, args, stdin) => {
        context(); assertNativeTool(tool);
        if (stdin || !['lookup', 'find-generic-password'].includes(args[0])) throw new Error('NATIVE_WRITE_UNSUPPORTED');
        try {
          const stdout = String(runtime.exec(profile.executable, profile.args ?? args,
            { encoding: 'utf8', cwd: '/', env: profile.env, timeout: 2000, maxBuffer: 4096 }));
          context(); assertNativeTool(tool);
          return { stdout, stderr: '', exitCode: 0 };
        } catch { throw new Error('Signing input unavailable'); }
      };
      const store = linux ? new LinuxSecretServiceStore(run, input) : new MacOsKeychainStore(run, input);
      const value = await store.loadSecret();
      context();
      if (!value) throw new Error('Signing input unavailable');
      return value;
    } });
}

export function registeredTransitProvider(provider: TransitProvider, session: Session, generation: string, enrollment?: { registry: HostRegistry; recheck(): Promise<void> }) {
  return registeredTransitClient(provider, session, generation, enrollment);
}
/** Explicit operator-only measurement client, including stale records; never enrolls. */
export function unqualifiedTransitMeasurementProvider(provider: TransitProvider, session: Session, generation: string,
  measurement: { hooks?: import('./transit-measurement-probes.js').TransitMeasurementHooks; wrongCa?: Buffer; caDigest: string }) {
  const view = readPublicHostContext(session.projectDir, true);
  if (!view || view.digest !== generation) throw new Error('HOST_REGISTRY_CHANGED');
  assertTransitCredentialKeySeparation(view.registry, provider);
  assertTransitMeasurementAllowed(provider, view.registry, measurement.caDigest);
  return registeredTransitClient(provider, session, generation, undefined, measurement);
}
