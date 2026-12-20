// Fixed manager invocations and serialized Bitwarden state never inherit ambient sessions.
import type { HostProvider } from './host-registry/schema-types.js';
import { parseProtectedJson } from './host-registry/json.mjs';
import type { SourceCommand } from './key-source-process.js';
import { SourceLifetime } from './key-source-lifetime.js';
import { sourceFailure } from './key-source-errors.js';
export type ManagerSource = Extract<HostProvider, { kind: 'onepassword' | 'bitwarden' }>;
export interface ManagerInputs {
  readInput(ref: string): Promise<string>;
  run(command: SourceCommand): Promise<Buffer>;
  toolPath(ref: string): string;
  environment: NodeJS.ProcessEnv;
  preflight(): Promise<void>;
  /** Cross-process lease on the registered state directory, including wait in the read deadline. */
  withStateLock<T>(path: string, signal: AbortSignal, work: () => Promise<T>): Promise<T>;
  interactive?: boolean;
}
const safeSession = (value: string) => /^[\x21-\x7e]{1,4096}$/.test(value);
export async function readManagerSource(provider: ManagerSource, io: ManagerInputs, life: SourceLifetime): Promise<Buffer> {
  if (provider.kind === 'onepassword' && provider.session.mode === 'desktop') throw sourceFailure('unsupported-profile');
  const run = async (args: string[], extra: NodeJS.ProcessEnv) => {
    await life.run(io.preflight);
    const result = await life.run(() => io.run({ executable: io.toolPath(provider.toolRef), args, env: { ...io.environment, ...extra },
      signal: life.controller.signal, timeoutMs: Math.min(2000, life.remaining), maxBytes: 16384 }));
    try { await life.run(io.preflight); return result; }
    catch (error) { result.fill(0); throw error; }
  };
  if (provider.kind === 'onepassword') {
    if (!provider.dedicatedSigningVault) throw sourceFailure('configuration');
    const extra: NodeJS.ProcessEnv = { OP_CACHE: 'false', OP_DEBUG: 'false' };
    if (provider.session.mode === 'service-account') {
      const token = await life.run(() => io.readInput(provider.session.mode === 'service-account' ? provider.session.inputRef : ''));
      if (!safeSession(token)) throw sourceFailure('malformed');
      extra.OP_SERVICE_ACCOUNT_TOKEN = token;
    }
    try { return await run(['--config', provider.configDir, '--account', provider.accountId, 'read', '--no-newline',
      `op://${provider.vaultId}/${provider.itemId}/${provider.fieldId}`], extra); }
    finally { delete extra.OP_SERVICE_ACCOUNT_TOKEN; }
  }
  if (!provider.dedicatedSigningAccount || ![provider.userId, provider.itemId].every(id =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))) throw sourceFailure('configuration');
  return life.run(() => io.withStateLock(provider.stateDir, life.controller.signal, async () => {
    const session = await life.run(() => io.readInput(provider.sessionInputRef));
    if (!safeSession(session)) throw sourceFailure('malformed');
    const extra = { BW_SESSION: session, BITWARDENCLI_APPDATA_DIR: provider.stateDir };
    try {
      const bytes = await run(['status', '--nointeraction'], extra);
      let status: any;
      try { status = parseProtectedJson(bytes, 16384); } catch { throw sourceFailure('malformed'); } finally { bytes.fill(0); }
      if (!status || typeof status !== 'object' || Array.isArray(status) || typeof status.status !== 'string') throw sourceFailure('malformed');
      if (status.status !== 'unlocked' || status.serverUrl !== provider.server || status.userId !== provider.userId) throw sourceFailure('manager-refused');
      const sync = await run(['sync', '--nointeraction'], extra); sync.fill(0);
      return await run(['get', 'password', provider.itemId, '--raw', '--nointeraction'], extra);
    } finally { extra.BW_SESSION = ''; }
  }));
}
