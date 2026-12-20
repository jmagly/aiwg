// Exported sources consume protected records only, through the same host selection and evidence store.
import { dirname, join } from 'node:path';
import { withSourceStateLock } from './source-state-lock.js';
import { LinuxSecretServiceStore, MacOsKeychainStore, type CommandRunner } from '../auth/credential-store.js';
import { readPublicHostContext } from '../security/trust-host-read.mjs';
import { canonicalJson } from '../security/artifact-trust.js';
import { maintenanceContext } from './host-registry/trust-maintenance.js';
import { accountPaths, checkedAncestors, checkedFile, digest } from './host-registry/files.mjs';
import { signingPreflight, linuxNativeEnvironment, macOsKeychainRead } from './host-registry/environment.mjs';
import { runtime } from './host-registry/runtime.mjs';
import { assertNativeTool } from './host-registry/native-tool.js';
import { assertSourceQualification } from './host-registry/source-qualification.js';
import { keySourceProvider, type ExportedSource } from './key-sources.js';
import { runSourceCommand } from './key-source-process.js';
import { sourceFailure } from './key-source-errors.js';
import { assertNativeSourceUniqueness } from './native-source-uniqueness.js';
import type { HostTool } from './host-registry/schema-types.js';
import type { Session } from './host.js';
export function assertSourceTool(tool: HostTool): void {
  for (const entry of [tool, ...tool.dependencies]) {
    const path = entry.path;
    for (let parent = path;; parent = dirname(parent)) {
      const st = runtime.fs.lstatSync(parent);
      if (st.isSymbolicLink() || st.uid !== 0 || st.mode & 0o022) throw sourceFailure('tool-changed');
      if (parent === dirname(parent)) break;
    }
    const before = runtime.fs.statSync(path);
    if (!before.isFile() || before.size > 32 * 1024 * 1024 || digest(runtime.fs.readFileSync(path)) !== entry.digest) throw sourceFailure('tool-changed');
    const after = runtime.fs.statSync(path);
    if (before.ino !== after.ino || before.dev !== after.dev || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw sourceFailure('tool-changed');
  }
}
export function registeredKeySource(provider: ExportedSource, session: Session, generation: string, enrollment = false) {
  const context = () => {
    signingPreflight(session.env, provider.kind !== 'tpm-credential');
    const view = maintenanceContext(session.projectDir) ?? readPublicHostContext(session.projectDir, true);
    if (!view || view.digest !== generation || !view.registry.providers.some(p => canonicalJson(p) === canonicalJson(provider))) throw sourceFailure('configuration');
    assertSourceQualification(provider, view.registry);
    return view;
  };
  const protectedRead = (path: string, limit: number) => {
    context(); const { account } = accountPaths(); const recheck = checkedAncestors(dirname(path), account.uid);
    const bytes = checkedFile(path, account.uid, limit); recheck(); context(); return bytes;
  };
  return keySourceProvider(provider, { env: session.env, totalMs: 8000, readMs: 2000,
    qualify: async () => { context(); }, preflight: async () => {
      if (enrollment) { context(); return; }
      const { selectedProvider } = await import('./host-registry/selection.js');
      if ((await selectedProvider(session, true)).generation !== generation) throw sourceFailure('configuration'); context();
    },
    environment: { HOME: accountPaths().account.homedir, LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    toolPath(ref) {
      if (provider.kind === 'onepassword') checkedAncestors(provider.configDir, accountPaths().account.uid, provider.configDir);
      const tool = context().registry.tools.find(t => t.id === ref);
      if (!tool) throw sourceFailure('tool-unavailable'); assertSourceTool(tool); return tool.path;
    },
    run: runSourceCommand,
    accountUid: () => accountPaths().account.uid,
    readBlob: async () => provider.kind === 'tpm-credential' ? protectedRead(provider.blobPath, 1024 * 1024) : Buffer.alloc(0),
    readCa: async () => provider.kind === 'vault-kv-v2' ? protectedRead(provider.caFile, 64 * 1024) : Buffer.alloc(0),
    async readInput(ref) {
      const registry = context().registry, input = registry.credentialInputs.find(i => i.id === ref);
      if (!input) throw sourceFailure('configuration');
      if (input.kind === 'private-file') {
        if (provider.kind !== 'vault-kv-v2' || provider.auth.method !== 'token-file' || provider.auth.inputRef !== ref) throw sourceFailure('configuration');
        return protectedRead(input.path, 4096).toString('utf8').replace(/\r?\n$/, '');
      }
      if (input.service !== 'aiwg.effect-signing.inputs' || input.account !== `input/${input.id}`) throw sourceFailure('configuration');
      const tool = registry.tools.find(t => t.id === input.toolRef);
      if (!tool) throw sourceFailure('tool-unavailable'); assertNativeTool(tool);
      const linux = runtime.platform() === 'linux';
      assertNativeSourceUniqueness(runtime.platform());
      const profile = linux ? { executable: tool.path, env: linuxNativeEnvironment(session.env), args: null } : macOsKeychainRead({ ...input, keychainPath: accountPaths().context.platformPaths.keychain });
      const runner: CommandRunner = async (_command, args, stdin) => {
        if (stdin || !['lookup', 'find-generic-password'].includes(args[0])) throw sourceFailure('read-only');
        context(); assertNativeTool(tool);
        try {
          const stdout = String(runtime.exec(profile.executable, profile.args ?? args, { encoding: 'utf8', cwd: '/', env: profile.env, timeout: 2000, maxBuffer: 4096 }));
          context(); assertNativeTool(tool); return { stdout, stderr: '', exitCode: 0 };
        } catch { throw sourceFailure('manager-refused'); }
      };
      const value = await (linux ? new LinuxSecretServiceStore(runner, input) : new MacOsKeychainStore(runner, input)).loadSecret();
      if (!value) throw sourceFailure('manager-refused'); return value;
    },
    async withStateLock(path, signal, work) {
      context(); const recheck = checkedAncestors(path, accountPaths().account.uid, path);
      return withSourceStateLock(join(path, '.aiwg-signing-read.lock'), signal, async () => {
        recheck(); context(); return work();
      });
    } });
}
