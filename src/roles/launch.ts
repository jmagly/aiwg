// Per-launch settings are content-addressed inputs of the existing invocation.
import { lstat, readFile, writeFile, realpath } from 'node:fs/promises';
import { readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { payloadDigest } from '../effects/identity.js';
import { qualificationDigest } from '../models/qualification-digest.mjs';
import { workerRoleRuntimeBinding } from '../models/worker-role-runtime.mjs';
import { inlineRoleHookCommand, roleHookConfigArgs } from '../models/worker-role-vendors.mjs';
import type { WorkerExecution } from '../config/worker-parallelism.js';
import type { WorkerAccessRoleBinding } from './worker.js';
import type { WorkerResolvedInvocation } from '../mission-protocol/types.js';
import { selectedProvider } from '../effects/host-registry/selection.js';
import { sourceResourceManifest } from '../effects/host-registry/source-resources.js';
import { readPublicHostContext } from '../security/trust-host-read.mjs';

export interface RoleHookContext {
  provider?: 'claude' | 'codex' | 'muse';
  hostNamespaces?: Record<string, string>;
  verifiedBundleDigest?: string;
  hiddenAuthorityPaths?: string[];
  authorityManifestDigest?: string;
  hostRegistryGeneration?: string;
  accessRole: WorkerAccessRoleBinding; cwd: string; briefPath: string; briefDigest: string;
  finalPath: string; permissions: WorkerExecution; runtimeDigest: string; scriptDigest: string;
}
const quote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;
export function renderRoleHookSettings(context: RoleHookContext) {
  const runtime = workerRoleRuntimeBinding();
  if (runtime.digest !== context.runtimeDigest || runtime.scriptDigest !== context.scriptDigest) throw new Error(`Role '${context.accessRole.name}': hook changed after qualification`);
  const encoded = Buffer.from(JSON.stringify(context)).toString('base64');
  const command = [process.execPath, runtime.script, encoded, payloadDigest(encoded)].map(quote).join(' ');
  const settings = JSON.stringify({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command, timeout: 30 }] }] } }) + '\n';
  return { path: `${context.finalPath}.role-${payloadDigest(settings).slice(7)}.json`, settings };
}
export async function prepareRoleHookSettings(input: Omit<RoleHookContext, 'runtimeDigest' | 'scriptDigest'>) {
  const runtime = workerRoleRuntimeBinding();
  const { effectSession } = await import('../effects/host.js');
  const session = await effectSession(input.cwd, 'custom');
  let authority: { resources: string[]; digest: string } | undefined, generation: string | undefined;
  if (!session.deps.keyStore) {
    const selected = await selectedProvider(session);
    const host = readPublicHostContext(input.cwd, true)!;
    if (host.digest !== selected.generation) throw new Error('HOST_REGISTRY_CHANGED');
    authority = sourceResourceManifest(host.registry); generation = selected.generation;
  }
  const keyPath = session.config.keyProvider?.path;
  const hiddenAuthorityPaths = [`/run/user/${process.getuid!()}/aiwg-ledger`, `${homedir()}/.ssh`, `${homedir()}/.gnupg`,
    ...(authority?.resources ?? []),
    ...(session.config.keyProvider?.type === 'file' && keyPath ? [dirname(resolve(input.cwd, keyPath))] : [])];
  // A key/SSH directory symlink must not reveal its canonical target through a
  // separate workspace/runtime grant. Preserve both spellings in the binding.
  for (const path of [...hiddenAuthorityPaths]) {
    try { const canonical = await realpath(path); if (!hiddenAuthorityPaths.includes(canonical)) hiddenAuthorityPaths.push(canonical); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const hostNamespaces = Object.fromEntries(['mnt', 'user', 'net', 'pid', 'ipc', 'uts'].map(name => [name, readlinkSync(`/proc/self/ns/${name}`)]));
  const rendered = renderRoleHookSettings({ ...input, hostNamespaces, hiddenAuthorityPaths, ...(authority ? { authorityManifestDigest: authority.digest, hostRegistryGeneration: generation } : {}), verifiedBundleDigest: input.accessRole.bundleDigest, runtimeDigest: runtime.digest, scriptDigest: runtime.scriptDigest });
  try { await writeFile(rendered.path, rendered.settings, { flag: 'wx', mode: 0o400 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const info = await lstat(rendered.path);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || await readFile(rendered.path, 'utf8') !== rendered.settings) throw new Error(`Role '${input.accessRole.name}': per-launch settings changed`);
  }
  return rendered.path;
}
export async function readRoleHookSettings(invocation: Pick<WorkerResolvedInvocation,
  'argv' | 'accessRole' | 'cwd' | 'briefPath' | 'briefDigest' | 'finalPath' | 'envNames'>, permissions?: WorkerExecution) {
  const name = invocation.accessRole!.name, args = invocation.argv ?? [];
  const provider = args.includes('--settings') ? 'claude' : args.some(arg => arg.startsWith('hooks.PreToolUse=')) ? 'codex' : 'muse';
  if (provider === 'claude' && args.filter(arg => arg === '--settings').length !== 1 || ['--bare', '--safe-mode'].some(flag => args.includes(flag))
    || invocation.envNames?.includes('CLAUDE_CODE_SAFE_MODE')) throw new Error(`Role '${name}': active per-launch hook settings required`);
  const inline = provider === 'claude' ? undefined : inlineRoleHookCommand(args, provider);
  const inlineContext = inline ? JSON.parse(Buffer.from(inline.encoded, 'base64').toString('utf8')) as RoleHookContext : undefined;
  const path = inlineContext ? renderRoleHookSettings(inlineContext).path : args[args.indexOf('--settings') + 1];
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0')) throw new Error(`Role '${name}': invalid hook settings path`);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error(`Role '${name}': unsafe hook settings`);
  const bytes = await readFile(path);
  if (path !== `${invocation.finalPath}.role-${payloadDigest(bytes).slice(7)}.json`) throw new Error(`Role '${name}': hook settings changed after resolution`);
  const command = JSON.parse(bytes.toString('utf8')).hooks?.PreToolUse?.[0]?.hooks?.[0]?.command;
  const match = / '([A-Za-z0-9+/=]+)' '(sha256:[a-f0-9]{64})'$/.exec(command ?? '');
  if (!match || payloadDigest(match[1]) !== match[2]) throw new Error(`Role '${name}': invalid hook command`);
  const context = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8')) as RoleHookContext;
  if ((context.provider ?? 'claude') !== provider || inline && (inline.encoded !== match[1] || inline.digest !== match[2])) throw new Error(`Role '${name}': hook provider binding changed`);
  if (inline) {
    const expected = roleHookConfigArgs(provider, bytes.toString('utf8'));
    const start = args.indexOf(expected[0]);
    if (start < 0 || expected.some((arg, index) => args[start + index] !== arg)
      || args.filter(arg => arg.startsWith('hooks') || arg === '--dangerously-bypass-hook-trust').length !== (provider === 'codex' ? 2 : 1)) throw new Error(`Role '${name}': hook configuration changed`);
  }
  if (renderRoleHookSettings(context).settings !== bytes.toString('utf8')
    || qualificationDigest(context.accessRole) !== qualificationDigest(invocation.accessRole)
    || ['cwd', 'briefPath', 'briefDigest', 'finalPath'].some(key => context[key as keyof RoleHookContext] !== invocation[key as keyof typeof invocation])
    || permissions && qualificationDigest(context.permissions) !== qualificationDigest(permissions)) throw new Error(`Role '${name}': hook invocation binding changed`);
  const session = await (await import('../effects/host.js')).effectSession(context.cwd, 'custom');
  if (!session.deps.keyStore) {
    const selected = await selectedProvider(session), host = readPublicHostContext(context.cwd, true)!;
    if (host.digest !== selected.generation || context.hostRegistryGeneration !== host.digest
      || context.authorityManifestDigest !== sourceResourceManifest(host.registry).digest) throw new Error('HOST_REGISTRY_CHANGED');
  }
  return { ...context, settingsPath: path };
}
