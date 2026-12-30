// Named role inputs for the shared bwrap backend. Never grant a host home or runtime tree.
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, join, relative, delimiter } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { importImpl } from '../../_resolve-impl.mjs';
import { roleBoundaryMarker } from './worker-role-boundary-check.mjs';
import { verificationWriteGrants } from './verification-backend.mjs';
import { roleMountPath } from './verification-bwrap.mjs';
import { proxyVariables } from './worker-role-network-policy.mjs';

const exists = async path => { try { return await lstat(path); } catch (e) { if (e.code !== 'ENOENT') throw e; } };
export function roleGrantIsHidden(grant, hidden, { system = false } = {}) {
  const inputs = [grant.source, grant.target].map(roleMountPath);
  return hidden.map(roleMountPath).some(path => inputs.some(input => input === path || input.startsWith(`${path}/`)
    || (!system || grant.writable) && path.startsWith(`${input}/`)));
}
export const roleAuthorityEnvironment = name => /^(DBUS_|SYSTEMD_|SSH_|GPG_|GNUPGHOME$|DOCKER_|CONTAINER_HOST$|CONTAINER_CONNECTION$|CONTAINERD_ADDRESS$|BUILDKIT_HOST$|PODMAN_|XDG_RUNTIME_DIR$|AIWG_EFFECT_LEDGER_|AIWG_RESOLVE_IMPL_FROM$|NODE_OPTIONS$|NODE_PATH$|LD_|PYTHONPATH$|PYTHONHOME$)/.test(name);
export function roleEnvironment(context, environment, home) {
  const env = {};
  for (const name of context.envNames ?? ['PATH', 'HOME']) {
    if (!roleAuthorityEnvironment(name) && ![...proxyVariables, 'NO_PROXY', 'no_proxy'].includes(name) && environment[name] !== undefined) env[name] = environment[name];
  }
  return { ...env, PATH: `${dirname(process.execPath)}:${environment.PATH ?? '/usr/bin:/bin'}`, HOME: home, TMPDIR: '/tmp',
    XDG_CONFIG_HOME: `${home}/.config`, XDG_CACHE_HOME: `${home}/.cache`, XDG_DATA_HOME: `${home}/.local/share`,
    CODEX_HOME: `${home}/.codex`, CLAUDE_CONFIG_DIR: `${home}/.claude`, MUSE_AUTH_PATH: `${home}/.config/muse/auth.json`, MUSE_NO_AUTO_UPDATE: '1', AIWG_ROLE_BOUNDARY: roleBoundaryMarker(context) };
}
export async function resolveRoleExecutable(command, environment) {
  if (command.startsWith('/')) return realpath(command);
  for (const parent of (environment.PATH ?? '/usr/bin:/bin').split(delimiter)) {
    if (parent.startsWith('/') && await exists(join(parent, command))) return realpath(join(parent, command));
  }
  throw new Error('Role vendor executable unavailable');
}
export async function roleRuntimeGrants(command, environment = process.env, provider) {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const inputs = [join(root, 'package.json'), join(root, 'dist/src'), join(root, 'node_modules'),
    join(root, 'schemas'),
    join(root, 'agentic/code/frameworks/ops-complete/schemas/metalanguage/ops-role.schema.json'),
    join(root, 'agentic/code/addons/aiwg-utils/workflow/schemas/workflow-role.schema.json'), join(root, 'agentic/code/providers'), join(root, 'tools'), join(root, 'src/models/worker-role-runtime.mjs'),
    join(root, 'src/models/worker-role-vendors.mjs'), join(root, 'src/models/qualification-digest.mjs'), process.execPath];
  const executable = await resolveRoleExecutable(command, environment);
  inputs.push(executable);
  if (provider === 'codex' && executable.endsWith('/bin/codex')) {
    const release = dirname(dirname(executable)), marker = join(release, 'codex-package.json');
    if (await exists(marker)) {
      const metadata = JSON.parse(await readFile(marker, 'utf8'));
      if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(metadata.version ?? '')
        || metadata.name && !['codex', '@openai/codex'].includes(metadata.name)) throw new Error('Unrecognized Codex release package');
      // Only a complete, self-contained release is restored, never .codex or
      // its parents. Reject sibling links that would import unrelated inputs.
      for (const [name, directory] of [['bin/codex', false], ['bin/codex-code-mode-host', false],
        ['bin/codex-exec-server', false], ['codex-path/rg', false], ['codex-resources', true]]) {
        const input = join(release, name), info = await lstat(input);
        if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) throw new Error('Unsafe Codex release sibling');
        if (!(await realpath(input)).startsWith(`${release}/`)) throw new Error('Unsafe Codex release sibling');
      }
      if ([environment.HOME, environment.CODEX_HOME, join(environment.HOME ?? homedir(), '.codex')].includes(release)) throw new Error('Codex release must be narrower than home/config');
      inputs.push(release);
    }
  }
  if (provider === 'muse') {
    const versionFile = join(dirname(executable), '.muse-version');
    if (await exists(versionFile)) {
      const version = (await readFile(versionFile, 'utf8')).trim();
      if (!/^[0-9]+\.[0-9]+\.[0-9]+-R[0-9]+(?:\.[0-9]+)?$/.test(version)) throw new Error('Unrecognized Muse launcher install');
      inputs.push(versionFile, join(dirname(executable), `muse-bin-${version}`));
    }
  }
  // Script CLIs require their package siblings (Codex includes a native platform package).
  let parent = dirname(executable);
  for (let i = 0; i < 6 && parent !== '/'; i++, parent = dirname(parent)) {
    const pkg = join(parent, 'package.json');
    if (await exists(pkg)) {
      if (!parent.includes('/node_modules/')) break;
      inputs.push(parent); break;
    }
  }
  const grants = [];
  for (const input of inputs) if (await exists(input)) {
    const source = await realpath(input);
    grants.push({ source, target: source });
    // Preserve package lookup paths when an installation uses a symlink.
    if (source !== input.replace(/\/$/, '')) grants.push({ source, target: input.replace(/\/$/, '') });
  }
  return { executable, grants };
}
export async function roleWorkspaceGrants(context) {
  const cwd = await realpath(context.cwd);
  // Reuse the verifier's narrower-than-home/tmp/root input contract. A project
  // below home is valid; restoring the home itself would reintroduce user layers.
  verificationWriteGrants({ worktree: cwd, home: await realpath(homedir()) });
  if (cwd === '/run') throw new Error(`Role '${context.accessRole.name}': workspace must be narrower than /run`);
  const { glob } = await importImpl(import.meta.url, 'policy/hitl.js');
  const { readWorkerScope, workerRuntimeExcludes } = await importImpl(import.meta.url, 'serve/worker-scope.mjs');
  const { resolveProjectAiwgDir } = await importImpl(import.meta.url, 'config/project-artifacts.js');
  const { workerRoleRuntimeForbidden } = await importImpl(import.meta.url, 'roles/tool-hook.js');
  const artifactRoot = resolveProjectAiwgDir(cwd);
  const scope = readWorkerScope(await readFile(context.briefPath));
  if (scope?.scopePolicy !== 'reject') throw new Error(`Role '${context.accessRole.name}': enforced brief unavailable`);
  const ceilings = [context.permissions.allowedPaths, scope.allowedPaths, context.permissions.inheritedAllowedPaths].filter(Boolean);
  const forbidden = [...scope.forbiddenPaths, ...scope.runtimeExcludes, ...workerRuntimeExcludes,
    ...context.permissions.forbiddenPaths ?? [], ...workerRoleRuntimeForbidden(context, { includeSiblingPatterns: false })];
  const hidden = (context.hiddenAuthorityPaths ?? []).map(roleMountPath);
  const excluded = ['.aiwg', '.git', '.aiwg-location', 'node_modules', '.ssh', '.gnupg',
    ...[artifactRoot, context.briefPath, context.accessRole.bundlePath, context.settingsPath,
      context.finalPath, `${context.finalPath}.last-message`, `${context.finalPath}.stdout`, `${context.finalPath}.stderr`,
      `${context.finalPath}.worker-brief`, ...context.hostRecordPaths ?? [], ...hidden]
      .filter(Boolean).map(file => relative(cwd, file)).filter(path => path && !path.startsWith('../'))];
  const allowed = path => ceilings.every(patterns => patterns.some(pattern => glob(pattern, path)))
    && !forbidden.some(pattern => glob(pattern, path));
  const coversSubtree = (pattern, path) => pattern.endsWith('**') && glob(pattern, `${path}/`);
  const authorityInScope = path => {
    const matches = pattern => glob(pattern, path) || glob(pattern, `${path}/`);
    // Project each glob below the directory without walking it or following
    // an alias. A recursive prefix can keep matching deeper descendants.
    const descendants = pattern => {
      if (coversSubtree(pattern, path)) return ['**'];
      const suffixes = [];
      for (let i = pattern.indexOf('/'); i >= 0; i = pattern.indexOf('/', i + 1)) {
        const prefix = pattern.slice(0, i);
        if (glob(prefix, path)) suffixes.push(pattern.slice(prefix.endsWith('**') ? i - 2 : i + 1));
      }
      return suffixes;
    };
    const denied = new Set(forbidden.flatMap(descendants));
    if (denied.has('**')) return false;
    if (!forbidden.some(matches) && ceilings.every(patterns => patterns.some(matches))) return true;
    const groups = ceilings.map(patterns => patterns.flatMap(descendants));
    if (groups.flat().some(suffix => !/[?*]/.test(suffix) && allowed(`${path}/${suffix}`))) return true;
    // Conflicting fixed prefixes or suffixes prove disjointness. Refuse
    // ambiguous intersections rather than treating wildcard text as a filename.
    const compatible = (a, b) => (a[0].startsWith(b[0]) || b[0].startsWith(a[0]))
      && (a.at(-1).endsWith(b.at(-1)) || b.at(-1).endsWith(a.at(-1)));
    const wildcards = groups.map(group => group.filter(suffix => /[?*]/.test(suffix) && !denied.has(suffix))
      .map(suffix => suffix.split(/[?*]/)));
    return wildcards.every(group => group.some(a => wildcards.every(other => other.some(b => compatible(a, b)))));
  };
  // Prove coverage of *future* descendants, not just the entries present today.
  // A trailing ** matched at the directory slash accepts every possible suffix.
  const covers = path => ceilings.every(patterns => patterns.some(pattern => coversSubtree(pattern, path)));
  // Conservative prefix overlap. Wildcards before a fixed prefix can match any
  // descendant, so ambiguous patterns retain leaf grants (and the hard limit).
  const overlaps = (pattern, path) => {
    const prefix = pattern.split(/[?*]/, 1)[0];
    return prefix.startsWith(`${path}/`) || path.startsWith(prefix) || prefix === path;
  };
  const combinable = path => covers(path) && !forbidden.some(pattern => overlaps(pattern, path))
    && !excluded.some(file => file === path || file.startsWith(`${path}/`));
  const grants = [], directories = [cwd];
  let visited = 0, files = 0;
  const walk = async dir => {
    const start = grants.length;
    let regular = true;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name), path = relative(cwd, file);
      // Other launches' settings/argument files are control-plane inputs, and
      // argument files can contain explicitly allowed vendor environment values.
      if (/^\.shell-[a-f0-9]{64}$/.test(entry.name)
        || /\.(?:bwrap-[a-f0-9]{64}\.args|role-[a-f0-9]{64}\.json|scope-records\.jsonl|launch-owner)$/.test(entry.name)) {
        regular = false; continue;
      }
      if (excluded.includes(path)) {
        if (hidden.includes(file) && (entry.isDirectory() || entry.isSymbolicLink()) && authorityInScope(path)) {
          throw new Error('Role grant overlaps a private key, credential directory or SSH/GPG home');
        }
        regular = false; continue;
      }
      if (++visited > 100000) throw new Error('Role boundary path enumeration exceeds bound');
      if (entry.isDirectory()) {
        if (!ceilings.every(patterns => patterns.some(pattern => overlaps(pattern, path))) || !await walk(file)) regular = false;
        continue;
      }
      // Neither sockets/devices nor symlinks/hardlinks can carry authority into a file grant.
      const info = await lstat(file);
      if (!info.isFile() || info.nlink !== 1 || !allowed(path)) { regular = false; continue; }
      if (++files > 50000) throw new Error('Role boundary file grants exceed bound');
      grants.push({ source: file, target: file, writable: context.permissions.sandbox === 'workspace-write' });
    }
    const path = relative(cwd, dir);
    if (path && regular && combinable(path)) {
      grants.length = start;
      grants.push({ source: dir, target: dir, writable: context.permissions.sandbox === 'workspace-write' });
    }
    return regular;
  };
  await walk(cwd);
  return { grants, directories };
}
/** A socket in a restored install or receipt directory is authority even on a read-only mount.
 * Never follow symlinks while scanning; destinations are reachable only if independently granted.
 */
export async function roleSocketMasks(grants) {
  const sockets = new Set(), seen = new Set(), scanned = new Map();
  let visited = 0;
  // `entry` is the stat result of a grant, then the listing's own type for everything below it:
  // system directories hold too many files to stat one by one on every launch.
  const walk = async (source, target, entry) => {
    if (++visited > 1000000) throw new Error('Role runtime socket enumeration exceeds bound');
    if (entry.isSocket()) sockets.add(target);
    else if (entry.isDirectory()) {
      let entries;
      try { entries = await readdir(source, { withFileTypes: true }); } catch (e) { if (['ENOENT', 'EACCES'].includes(e.code)) return; throw e; }
      for (const child of entries) {
        if (child.isSocket() || child.isDirectory()) await walk(join(source, child.name), join(target, child.name), child);
        else visited++;
      }
    }
  };
  for (const grant of grants) {
    const key = `${grant.source}\0${grant.target}`;
    if (!seen.has(key)) {
      seen.add(key);
      if (scanned.has(grant.source)) for (const suffix of scanned.get(grant.source)) sockets.add(grant.target + suffix);
      else {
        const before = new Set(sockets);
        let info;
        try { info = await lstat(grant.source); } catch (e) { if (!['ENOENT', 'EACCES'].includes(e.code)) throw e; }
        if (info) await walk(grant.source, grant.target, info);
        scanned.set(grant.source, [...sockets].filter(path => !before.has(path)).map(path => path.slice(grant.target.length)));
      }
    }
  }
  return [...sockets];
}
export async function roleSystemGrants() {
  const inputs = ['/usr/bin', '/usr/sbin', '/usr/lib', '/usr/lib64', '/usr/share/terminfo', '/usr/share/zoneinfo',
    '/bin', '/sbin', '/lib', '/lib64', '/etc/ssl', '/etc/ca-certificates', '/etc/resolv.conf',
    '/etc/hosts', '/etc/nsswitch.conf', '/etc/passwd', '/etc/group', '/etc/localtime'];
  const grants = [];
  for (const input of inputs) if (await exists(input)) grants.push({ source: await realpath(input), target: input });
  return grants;
}
export async function roleVendorAuthGrants(provider, environment, privateHome) {
  const home = environment.HOME ?? homedir();
  const inputs = provider === 'codex'
    ? [[join(environment.CODEX_HOME ?? join(home, '.codex'), 'auth.json'), `${privateHome}/.codex/auth.json`]]
    : provider === 'claude'
      ? [[join(environment.CLAUDE_CONFIG_DIR ?? join(home, '.claude'), '.credentials.json'), `${privateHome}/.claude/.credentials.json`]]
      : [[environment.MUSE_AUTH_PATH ?? join(environment.XDG_CONFIG_HOME ?? join(home, '.config'), 'muse', 'auth.json'), `${privateHome}/.config/muse/auth.json`]];
  const grants = [];
  for (const [input, target] of inputs) if (await exists(input)) {
    const source = await realpath(input), info = await lstat(source);
    if (!info.isFile() || info.nlink !== 1) throw new Error('Role vendor auth must be a single regular file');
    grants.push({ source, target });
  }
  return grants;
}
