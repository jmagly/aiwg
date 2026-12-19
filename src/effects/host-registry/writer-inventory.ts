// Bind AIWG writer identities, selected runtime closure and live process inventory to strict activation.
import { existsSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { effectSession } from '../host.js';
import { requireStrictApprovalFormats } from '../approval-format-capability.js';
import { optionalPublic } from './inventory.js';
import { accountPaths, digest } from './files.mjs';
import { objectDigest } from './operation.js';
import type { HostProject } from './schema-types.js';
import { getConfigPath } from '../../config/control-config-path.js';
import { aiwgCommand, configuredCommands, writerDocument } from './writer-commands.js';
import { currentRuntimeRoot, resolveWriterRuntime, writerChannel } from './writer-runtime.js';
import { liveWriterInventory, type WriterRow } from './writer-processes.js';
export { writerInventoryOS } from './writer-processes.js';

const owners = ['src/effects/ledger.ts', 'src/effects/authorization-store.ts', 'src/effects/authorization-trust.ts',
  'src/effects/records.ts', 'src/effects/store.ts', 'src/effects/keys.ts', 'src/effects/keyring.ts', 'src/effects/lifecycle.ts',
  'src/effects/authorization-approval.ts', 'src/effects/authorization-commit-check.ts', 'src/effects/authorization-committed.ts',
  'src/effects/host-registry/writer-inventory.ts', 'src/effects/host-registry/strict-history.ts', 'src/effects/host-registry/strict-eligibility.ts',
  'src/policy/hitl-durable.ts', 'src/policy/hitl-durable-store.ts', 'src/effects/host-registry/writer-commands.ts',
  'src/effects/host-registry/writer-hooks.ts', 'src/extensions/verified-hook-command.ts',
  'src/extensions/claude-hook-definitions.ts', 'src/smiths/hook-bridge/factory-translator.ts', 'src/effects/host-registry/writer-runtime.ts', 'src/effects/host-registry/writer-processes.ts',
  'bin/aiwg.mjs', 'src/channel/manager.mjs', 'src/installation/manager.mjs', 'src/config/user-config-dir.mjs', 'src/providers/provider-definitions.mjs',
  'src/policy/authorization-strict-capture.ts', 'src/policy/authorization-capture.ts', 'src/policy/authorization-capture-trust.ts',
  'src/policy/authorization-capture-inputs.ts', 'src/policy/authorization-capture-identity.ts',
  'src/policy/authorization-workspaces.ts', 'src/policy/authorization-prepare-context.ts',
  'src/effects/host-registry/strict-capture-preflight.ts', 'src/effects/host-registry/strict-key-separation.ts',
  'src/effects/host-registry/selection.ts', 'src/effects/host-registry/schema-routine-history.mjs', 'src/effects/host-registry/schema-root-separation.mjs',
  'src/security/trust-public-file.mjs', 'src/security/exact-role-authority.ts', 'src/effects/authorization-bundle-policy.ts',
  'src/policy/rebind-use.ts',
  'src/policy/authorization-role-capture.ts', 'src/cli/handlers/effect.ts', 'src/mcp/tools/authorization.mjs',
  'src/mcp/tools/role-authorization.mjs', 'src/roles/audit.ts', 'src/roles/tool-hook.ts',
  'src/models/worker-installation.mjs', 'tools/ralph-external/lib/worker-role-grants.mjs'];
type InventoryEntry = { path: string; digest: string | null };
const refuse = (reason: string, entry = ''): never => { throw new Error(`${reason}${entry ? `: ${entry}` : ''}`); };
export async function writerInventory(project: HostProject, observed: string[]) {
  const capability = await requireStrictApprovalFormats();
  if (capability.grantVersion !== 3 || capability.recordVersion !== 2 || capability.bundleVersion !== 2) refuse('STRICT_WRITER_VERSION_UNSUPPORTED');
  const configured = (await effectSession(project.workspace.path, 'custom')).config.writer ?? 'cli';
  const writers = [...new Set([...observed, configured])].sort();
  if (writers.some(writer => writer !== 'cli')) throw new Error('STRICT_WRITER_INVENTORY_UNKNOWN');
  const root = currentRuntimeRoot(import.meta.url);
  const names = ['package.json', 'schemas/effects/AuthorizationGrant.v3.schema.json', 'schemas/effects/EffectRecord.v2.schema.json',
    'schemas/effects/AuthorizationBundle.v2.schema.json', 'src/effects/approval-format-capability.ts', ...owners];
  const installedPath = (name: string) => {
    const source = join(root, name), compiled = join(root, `dist/${name.replace(/\.ts$/, '.js')}`);
    if (name.startsWith('src/') && import.meta.url.includes('/dist/src/')) {
      if (!existsSync(compiled)) return refuse('STRICT_WRITER_INVENTORY_UNAVAILABLE', compiled);
      return compiled;
    }
    return existsSync(source) ? source : compiled;
  };
  const entries: InventoryEntry[] = [];
  const capture = (path: string): Buffer | null => {
    const bytes = optionalPublic(path); entries.push({ path, digest: bytes ? digest(bytes) : null }); return bytes;
  };
  let installedAt = 0;
  for (const name of names) {
    const path = installedPath(name);
    if (!capture(path)) refuse('STRICT_WRITER_INVENTORY_UNAVAILABLE', path);
    installedAt = Math.max(installedAt, statSync(path).ctimeMs);
  }
  const pkg = writerDocument(optionalPublic(join(root, 'package.json'))!, join(root, 'package.json'));
  if (!['aiwg', '@aiwg/cli'].includes(String(pkg.name)) || typeof pkg.version !== 'string'
    || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) refuse('STRICT_WRITER_VERSION_UNAVAILABLE');
  const version = pkg.version as string, home = accountPaths().account.homedir;
  const rows: WriterRow[] = [{ entry: 'cli', runtime: root, version, state: 'current', pid: process.pid, command: 'aiwg effect keys enroll', reason: null, startedAt: null }];
  const selection = await writerChannel(root, process.env.AIWG_CONFIG ? { AIWG_CONFIG: process.env.AIWG_CONFIG } : {}, home, capture, 'cli');
  for (const candidate of new Set([selection.runtimeRoot, selection.recordedRoot].filter((value): value is string => value !== undefined))) {
    const other = capture(join(candidate, 'package.json'));
    if (!other) refuse('STRICT_WRITER_INVENTORY_UNAVAILABLE', selection.sourcePath);
    const metadata = writerDocument(other!, selection.sourcePath);
    if (realpathSync(candidate) !== root || metadata.version !== version) refuse('STRICT_WRITER_VERSION_UNSUPPORTED', `${selection.sourcePath} runtime=${candidate} version=${String(metadata.version)}`);
  }
  const configFiles = new Set<string>([getConfigPath(project.workspace.path)]);
  for (const directory of [join(home, '.aiwg'), join(home, '.config/aiwg')]) {
    for (const name of ['aiwg.config', 'mcp-servers.json', 'worker-installations.json']) configFiles.add(join(directory, name));
  }
  const providerDefinitionsUrl = new URL('../../providers/provider-definitions.mjs', import.meta.url).href;
  const { listRuntimeProviderDefinitions } = await import(providerDefinitionsUrl) as {
    listRuntimeProviderDefinitions(): Array<{ mcp: { configPath: { scope: string; path: string } } }>;
  };
  for (const provider of listRuntimeProviderDefinitions()) {
    const location = provider.mcp.configPath;
    configFiles.add(join(location.scope === 'home' ? home : project.workspace.path, location.path));
  }
  for (const base of [project.workspace.path, home]) {
    for (const provider of ['claude', 'codex', 'factory', 'muse', 'hermes', 'cursor', 'agents', 'omp']) {
      for (const file of ['settings.json', 'settings.local.json', 'hooks.json', 'hooks/hooks.json']) configFiles.add(join(base, `.${provider}`, file));
    }
    configFiles.add(join(base, '.mcp.json')); configFiles.add(join(base, '.codex/config.toml')); configFiles.add(join(base, '.factory/mcp.json'));
  }
  for (const path of [...configFiles].sort()) {
    const bytes = capture(path); if (!bytes) continue;
    const config = writerDocument(bytes, path);
    // Registrations and parallelism describe workers launched by this runtime, not a loaded old writer.
    for (const command of configuredCommands(config, path)) {
      const aiwg = aiwgCommand(command.argv, command.entry, capture, () => resolve(project.workspace.path, command.cwd ?? '.')); if (!aiwg) continue;
      const selectors = { ...(process.env.AIWG_CONFIG ? { AIWG_CONFIG: process.env.AIWG_CONFIG } : {}),
        ...(process.env.AIWG_ROOT ? { AIWG_ROOT: process.env.AIWG_ROOT } : {}), ...command.env };
      const script = aiwg.hook && selectors.AIWG_ROOT ? join(selectors.AIWG_ROOT, 'bin/aiwg.mjs') : aiwg.script;
      const runtime = await resolveWriterRuntime(script, aiwg.launcher, resolve(project.workspace.path, command.cwd ?? '.'), selectors, home, capture, command.entry, !!aiwg.hook);
      if (!runtime) continue;
      const unsupported = runtime.runtime !== root || runtime.version !== version;
      rows.push({ entry: command.entry, runtime: runtime.runtime, version: runtime.version, state: unsupported ? 'restart-needed' : 'current', pid: null,
        command: 'aiwg configured writer', reason: unsupported ? 'STRICT_WRITER_VERSION_UNSUPPORTED' : null, startedAt: null });
    }
  }
  const lockPath = join(project.workspace.path, 'package-lock.json'), lockBytes = capture(lockPath);
  if (lockBytes) {
    const packages = writerDocument(lockBytes, lockPath).packages as Record<string, { version?: string }> | undefined;
    for (const name of ['aiwg', '@aiwg/cli']) {
      const pinned = packages?.[`node_modules/${name}`]; if (!pinned) continue;
      const path = resolve(project.workspace.path, 'node_modules', name);
      if (pinned.version !== version) refuse('STRICT_WRITER_VERSION_UNSUPPORTED', `${lockPath}#${name} version=${pinned.version}`);
      if (!existsSync(path)) refuse('STRICT_WRITER_INVENTORY_UNAVAILABLE', path);
      if (realpathSync(path) !== root) refuse('STRICT_WRITER_VERSION_UNSUPPORTED', `${lockPath}#${name} runtime=${path} version=${pinned.version}`);
    }
  }
  rows.push(...await liveWriterInventory(accountPaths().account.uid, home, root, version, installedAt, capture));
  // The enrolling process changes across preview/authorize invocations; it is the same verified runtime.
  rows[0].pid = null;
  const inputs = [...new Map(entries.map(entry => [entry.path, entry])).values()].sort((a, b) => a.path.localeCompare(b.path));
  return { writers, runtimeVersion: version, inventory: rows, digest: objectDigest({ inputs, rows }), entries: inputs };
}
