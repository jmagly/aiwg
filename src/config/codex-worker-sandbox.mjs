// Validate and render the opt-in Codex cache and Nix socket permissions.
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { qualificationDigest } from '../models/qualification-digest.mjs';

export const NIX_DAEMON_SOCKET = '/nix/var/nix/daemon-socket/socket';
const profile = 'aiwg-nix-worker';
// Codex 0.163.0: --help/exec --help expose -c and --add-dir. The named
// permissions profile was checked model-free with `codex sandbox` on titan.
// Enable the proxy boundary: network.enabled alone grants broad network access.
// An empty domain map permits no HTTP destinations; the only requested Unix
// socket bridge is the Nix daemon. Never enable unrestricted network or all Unix sockets.
// Replace the entire named profile so project config cannot add filesystem
// roots or other network permissions under this profile name.
const nixOverrides = [
  'features.network_proxy=true',
  `default_permissions="${profile}"`,
  `permissions.${profile}={extends=":workspace",filesystem={},network={enabled=true,domains={},unix_sockets={"${NIX_DAEMON_SOCKET}"="allow"}}}`,
];

function contains(root, filename) {
  return filename === root || filename.startsWith(`${root}/`);
}

// Resolve existing ancestors too: missing cache directories must not hide a
// symlink to HOME, /, a system directory or another user's home.
function canonical(filename) {
  try { return realpathSync(filename); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return path.join(canonical(path.dirname(filename)), path.basename(filename));
  }
}

export function normalizeCodexSandboxSettings(settings = {}, home = homedir()) {
  const roots = settings.extraWritableRoots ?? [];
  if (!Array.isArray(roots) || roots.length > 16 || roots.some(root => typeof root !== 'string')) {
    throw new Error('extraWritableRoots requires at most 16 absolute or ~-relative paths');
  }
  if (settings.nixDaemonSocket !== undefined && typeof settings.nixDaemonSocket !== 'boolean') {
    throw new Error('nixDaemonSocket must be a boolean');
  }
  const canonicalHome = canonical(home);
  const extraWritableRoots = roots.map(root => {
    if ((!path.isAbsolute(root) && !root.startsWith('~/')) || /[\x00-\x1f\x7f]/.test(root)) {
      throw new Error('extraWritableRoots requires absolute or ~-relative paths');
    }
    const expanded = path.resolve(root.startsWith('~/') ? path.join(home, root.slice(2)) : root);
    const resolved = canonical(expanded);
    const broad = filename => filename.split('/').filter(Boolean).length < 3
      || contains(filename, canonicalHome) || path.dirname(filename) === canonicalHome
      || ['/etc', '/proc', '/sys', '/dev', '/usr', '/bin', '/sbin', '/boot', '/nix', '/run'].some(base => contains(base, filename))
      || (['/home', '/root'].some(base => contains(base, filename)) && !contains(canonicalHome, filename));
    if (broad(expanded) || broad(resolved)) throw new Error('extraWritableRoots rejects HOME, system and overly broad roots');
    try { if (!statSync(resolved).isDirectory()) throw new Error('extraWritableRoots must name directories'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return resolved;
  });
  if (new Set(extraWritableRoots).size !== roots.length) throw new Error('extraWritableRoots contains duplicate roots');
  return { extraWritableRoots: extraWritableRoots.sort(), nixDaemonSocket: settings.nixDaemonSocket === true };
}

export function codexSandboxSettingsMatch(recorded, configured) {
  const current = normalizeCodexSandboxSettings(configured);
  return qualificationDigest(recorded ?? normalizeCodexSandboxSettings()) === qualificationDigest(current);
}

export function codexSandboxArgs(settings, sandbox = 'workspace-write', probe = false, cliVersion) {
  const normalized = normalizeCodexSandboxSettings(settings);
  const { extraWritableRoots: roots, nixDaemonSocket } = normalized;
  if ((roots.length || nixDaemonSocket) && sandbox !== 'workspace-write') {
    throw new Error('Codex cache/socket permissions require workspace-write');
  }
  if (nixDaemonSocket) {
    const version = /^0\.([0-9]+)\.[0-9]+$/.exec(cliVersion ?? '');
    if (!probe && (!version || Number(version[1]) < 163)) {
      throw new Error('Nix daemon socket permissions require evidenced Codex 0.163.0 or newer');
    }
    const overrides = [...nixOverrides];
    // The sandbox subcommand has no --add-dir; express the identical roots
    // through its named profile. exec uses the documented native --add-dir.
    if (probe && roots.length) overrides.push(`permissions.${profile}.filesystem={${roots.map(root => `${JSON.stringify(root)}="write"`).join(',')}}`);
    return [...overrides.flatMap(value => ['-c', value]), ...(probe ? [] : roots.flatMap(root => ['--add-dir', root]))];
  }
  return probe
    ? ['-c', `sandbox_mode=${JSON.stringify(sandbox)}`, '-c', 'sandbox_workspace_write.network_access=false',
      ...(roots.length ? ['-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`] : [])]
    : ['-s', sandbox === 'external' ? 'danger-full-access' : sandbox, ...roots.flatMap(root => ['--add-dir', root])];
}

// Reduce only the fixed Nix permission grammar to the existing sandbox pair;
// the native control validator still rejects all other overrides and flags.
export function stripCodexSandboxArgs(args, sandbox) {
  const stripped = [];
  const found = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--add-dir') {
      if (sandbox !== 'workspace-write') throw new Error('Additional roots require workspace-write');
      normalizeCodexSandboxSettings({ extraWritableRoots: [args[++index]] });
    } else if (args[index] === '-c' && nixOverrides.includes(args[index + 1])) {
      found.push(args[++index]);
    } else stripped.push(args[index]);
  }
  if (found.length) {
    if (sandbox !== 'workspace-write' || found.length !== nixOverrides.length
      || new Set(found).size !== nixOverrides.length || stripped.includes('-s')) throw new Error('Ambiguous Nix sandbox controls');
    stripped.splice(2, 0, '-s', 'workspace-write');
  }
  return stripped;
}
