// Existing credential-store reads use protected coordinates, a pinned helper executable and a fixed account session.
import { LinuxSecretServiceStore, MacOsKeychainStore, type CommandRunner } from '../auth/credential-store.js';
import { LedgerSigningKey, parseLedgerPrivateKey, type LedgerSigner } from './keys.js';
import { linuxNativeEnvironment, macOsKeychainRead, signingPreflight } from './host-registry/environment.mjs';
import { runtime } from './host-registry/runtime.mjs';
import { assertNativeTool } from './host-registry/native-tool.js';
import type { HostProvider, HostTool } from './host-registry/schema-types.js';
import type { Session } from './host.js';
import { sourceFailure } from './key-source-errors.js';
import { assertNativeSourceUniqueness } from './native-source-uniqueness.js';
export type RegisteredOpaqueSigner = LedgerSigner;
export async function readExistingNativeKey(provider: Extract<HostProvider, { kind: 'keychain' }>, tool: HostTool, env = process.env): Promise<LedgerSigningKey> {
  signingPreflight(env); assertNativeTool(tool);
  if (provider.access !== 'read-only' || provider.service === 'aiwg.openbao') throw new Error('NATIVE_EXISTING_READ_REQUIRED');
  const platform = runtime.platform();
  if (provider.encoding !== 'legacy-auto') assertNativeSourceUniqueness(platform);
  const profile = platform === 'linux' ? { executable: tool.path, env: linuxNativeEnvironment(env), args: null }
    : macOsKeychainRead(provider);
  const run: CommandRunner = async (_command, args, stdin) => {
    if (stdin || !['lookup', 'find-generic-password'].includes(args[0])) throw new Error('NATIVE_WRITE_UNSUPPORTED');
    try { return { stdout: String(runtime.exec(profile.executable, profile.args ?? args, { encoding: 'utf8', cwd: '/', env: profile.env, timeout: 2000, maxBuffer: 16384 })), stderr: '', exitCode: 0 }; }
    catch { throw sourceFailure('manager-refused'); }
  };
  const identity = { service: provider.service, account: provider.account };
  const store = platform === 'linux' ? new LinuxSecretServiceStore(run, identity) : new MacOsKeychainStore(run, identity);
  const secret = await store.loadSecret();
  if (!secret) throw sourceFailure('manager-refused');
  assertNativeTool(tool); signingPreflight(env);
  return new LedgerSigningKey(parseLedgerPrivateKey(secret));
}
export async function loadRegisteredNativeKey(provider: Extract<HostProvider, { kind: 'keychain' }>, session: Session, deferRingCheck = false): Promise<LedgerSigningKey> {
  const { selectedProvider } = await import('./host-registry/selection.js');
  const selected = await selectedProvider(session, deferRingCheck);
  if (selected.provider.id !== provider.id) throw new Error('HOST_REGISTRY_CHANGED');
  const { readPublicHostContext } = await import('../security/trust-host-read.mjs');
  const { maintenanceContext } = await import('./host-registry/trust-maintenance.js');
  const context = maintenanceContext(session.projectDir) ?? readPublicHostContext(session.projectDir, true)!;
  const tool = context.registry.tools.find(tool => tool.id === provider.toolRef);
  if (!tool || context.digest !== selected.generation) throw new Error('HOST_REGISTRY_CHANGED');
  return readExistingNativeKey(provider, tool, session.env);
}
export async function loadRegisteredOpaqueSigner(provider: Exclude<HostProvider, { kind: 'file' | 'keychain' }>, session: Session,
  options: { signal?: AbortSignal } = {}): Promise<RegisteredOpaqueSigner> {
  const { isExportedSource } = await import('./key-sources.js');
  if (isExportedSource(provider)) {
    const { selectedProvider } = await import('./host-registry/selection.js');
    const { registeredKeySource } = await import('./registered-key-sources.js');
    const selected = await selectedProvider(session, true);
    if (selected.provider.id !== provider.id || !isExportedSource(selected.provider)) throw new Error('HOST_REGISTRY_CHANGED');
    return registeredKeySource(selected.provider, session, selected.generation).load(options);
  }
  if (provider.kind === 'transit') {
    const { selectedProvider } = await import('./host-registry/selection.js');
    const { registeredTransitProvider } = await import('./registered-transit.js');
    const selected = await selectedProvider(session, true);
    if (selected.provider.id !== provider.id || selected.provider.kind !== 'transit') throw new Error('HOST_REGISTRY_CHANGED');
    return registeredTransitProvider(selected.provider, session, selected.generation).load(options);
  }
  if (provider.kind === 'plugin') {
    const { selectedProvider } = await import('./host-registry/selection.js');
    const { registeredProcessProvider } = await import('./registered-process.js');
    const selected = await selectedProvider(session, true);
    if (selected.provider.id !== provider.id || selected.provider.kind !== 'plugin') throw new Error('HOST_REGISTRY_CHANGED');
    return registeredProcessProvider(selected.provider, session, selected.generation).load(options);
  }
  throw new Error('not implemented in this part: asynchronous opaque routine signing requires the signing-provider owner');
}
