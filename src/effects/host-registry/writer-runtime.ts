// Resolve configured launcher/runtime identity using the launcher's read-only channel selection.
import { accessSync, constants, existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { loadConfig, resolveEffectiveInstallationRoot } from '../../channel/manager.mjs';
import { resolveUserConfigDir } from '../../config/user-config-dir.mjs';
import { writerDocument } from './writer-commands.js';
export type Capture = (path: string) => Buffer | null;
export type RuntimeIdentity = { runtime: string; version: string; installedAt: number };
const fail = (reason: string, entry: string): never => { throw new Error(`${reason}: ${entry}`); };
export async function resolveWriterRuntime(script: string, launcher: boolean, cwd: string, env: Record<string, string>, home: string, capture: Capture, entry: string, directRuntime = false): Promise<RuntimeIdentity | null> {
  let executable: string;
  if (script.includes('/')) executable = resolve(cwd, script);
  else {
    executable = '';
    for (const directory of (env.PATH ?? process.env.PATH ?? '').split(':')) {
      const path = resolve(cwd, directory || '.', script);
      // Bind PATH precedence as well as the selected target; never execute the binary.
      if (!existsSync(path)) { capture(path); continue; }
      try { accessSync(path, constants.X_OK); executable = path; break; } catch { continue; }
    }
    if (!executable) return fail('STRICT_WRITER_INVENTORY_UNAVAILABLE', entry);
  }
  let actual: string;
  try { actual = realpathSync(executable); } catch { return fail('STRICT_WRITER_INVENTORY_UNAVAILABLE', entry); }
  let root = dirname(actual), found = false;
  for (let depth = 0; depth < 12; depth++) {
    const bytes = capture(join(root, 'package.json'));
    if (bytes) {
      const metadata = writerDocument(bytes, join(root, 'package.json'));
      if (['aiwg', '@aiwg/cli'].includes(String(metadata.name))) { found = true; break; }
      if (!launcher) return null;
      return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
    }
    const parent = dirname(root); if (parent === root) break; root = parent;
  }
  if (!found || launcher && actual !== join(root, 'bin/aiwg.mjs')) return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
  if (!capture(actual)) return fail('STRICT_WRITER_INVENTORY_UNAVAILABLE', entry);
  let configTime = 0;
  // Generated hooks import the selected runtime directly, bypassing launcher channel selection.
  if (launcher && !directRuntime) {
    const selected = await writerChannel(root, env, home, capture, entry);
    configTime = selected.installedAt;
    try { root = realpathSync(selected.runtimeRoot); } catch { return fail('STRICT_WRITER_INVENTORY_UNAVAILABLE', entry); }
  }
  // A staged package can predate the process while its launcher link was replaced later.
  for (let path = executable; ; path = dirname(path)) {
    const identity = lstatSync(path);
    if (identity.isSymbolicLink()) configTime = Math.max(configTime, identity.ctimeMs);
    if (dirname(path) === path) break;
  }
  const path = join(root, 'package.json'), bytes = capture(path);
  if (!bytes) return fail('STRICT_WRITER_INVENTORY_UNAVAILABLE', entry);
  const pkg = writerDocument(bytes, path);
  if (!['aiwg', '@aiwg/cli'].includes(String(pkg.name)) || typeof pkg.version !== 'string'
    || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) return fail('STRICT_WRITER_VERSION_UNAVAILABLE', entry);
  // ctime detects in-place replacement even when package managers preserve archive mtimes.
  return { runtime: root, version: pkg.version, installedAt: Math.max(configTime, statSync(root).ctimeMs, statSync(path).ctimeMs, statSync(actual).ctimeMs) };
}
export const currentRuntimeRoot = (url: string): string => realpathSync(new URL(url.includes('/dist/src/') ? '../../../../' : '../../../', url));
export function nodeExecutable(path: string): boolean { return /^(?:node|nodejs|node-v[0-9].*)$/.test(basename(path)); }

export async function writerChannel(root: string, env: Record<string, string>, home: string, capture: Capture, entry: string) {
  const options = { homeDir: env.HOME ?? home, env: { ...env, PATH: env.PATH ?? process.env.PATH }, actualRoot: root, createIfMissing: false };
  const directory = resolveUserConfigDir(options);
  let installedAt = 0;
  for (const name of ['channel.json', 'installation.json']) {
    const path = join(directory, name), bytes = capture(path);
    if (bytes) { writerDocument(bytes, path); installedAt = Math.max(installedAt, statSync(path).ctimeMs); }
  }
  let config: Awaited<ReturnType<typeof loadConfig>>;
  try { config = await loadConfig(options); } catch { return fail('STRICT_WRITER_CONFIG_UNAVAILABLE', directory); }
  const runtimeRoot = resolveEffectiveInstallationRoot(root, config);
  if (typeof runtimeRoot !== 'string' || !isAbsolute(runtimeRoot)) return fail('STRICT_WRITER_INVENTORY_UNAVAILABLE', entry);
  return { runtimeRoot, recordedRoot: config.installation?.root as string | undefined, installedAt,
    sourcePath: join(directory, config.installation ? 'installation.json' : 'channel.json') };
}
