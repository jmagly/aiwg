// Extend the existing transient-unit contract; no degraded role execution.
import { readFile, readdir, realpath } from 'node:fs/promises';
import { relative, resolve, join, basename } from 'node:path';
import { importImpl } from '../../_resolve-impl.mjs';
import { probeSystemdVerificationCapabilities } from './verification-systemd.mjs';
import { prepareCodexRoleHome } from './worker-role-codex-home.mjs';
import { roleBoundaryMarker } from './worker-role-boundary-check.mjs';

export function requireRoleIsolation(name, probe = probeSystemdVerificationCapabilities) {
  const capabilities = probe({ force: true });
  const missing = ['writeConfinement', 'networkIsolation', 'noNewPrivileges', 'tmpIsolation', 'tmpWriteConfinement']
    .filter(key => capabilities[key] !== 'enforced');
  if (missing.length) throw Object.assign(new Error(`Role '${name}': ISOLATION_UNAVAILABLE: ${capabilities.reason}; missing ${missing.join(', ')}`), { code: 'ISOLATION_UNAVAILABLE' });
  return capabilities;
}
const safePath = path => {
  if (!path.startsWith('/') || /[\s:%\\\x00-\x1f"']/.test(path)) throw new Error('Role boundary path contains systemd path-list metacharacters');
  return path;
};
export async function roleBoundaryProperties(context) {
  const cwd = safePath(await realpath(context.cwd));
  const permissions = context.permissions;
  const { glob } = await importImpl(import.meta.url, 'policy/hitl.js');
  const { readWorkerScope } = await importImpl(import.meta.url, 'serve/worker-scope.mjs');
  const { resolveProjectAiwgDir } = await importImpl(import.meta.url, 'config/project-artifacts.js');
  const artifactRoot = resolveProjectAiwgDir(cwd);
  const scope = readWorkerScope(await readFile(context.briefPath));
  if (scope?.scopePolicy !== 'reject') throw new Error(`Role '${context.accessRole.name}': enforced brief unavailable`);
  const ceilings = [permissions.allowedPaths, scope.allowedPaths, permissions.inheritedAllowedPaths].filter(Boolean);
  const forbidden = [...scope.forbiddenPaths, ...permissions.forbiddenPaths ?? []];
  const allowed = path => ceilings.every(patterns => patterns.some(pattern => glob(pattern, path))) && !forbidden.some(pattern => glob(pattern, path));
  const properties = ['NoNewPrivileges=yes', 'PrivateUsers=yes', 'PrivateTmp=yes', 'ReadOnlyPaths=/', `BindReadOnlyPaths=${cwd}`];
  for (const file of [context.briefPath, context.accessRole.bundlePath, context.settingsPath].filter(Boolean)) properties.push(`BindReadOnlyPaths=${safePath(await realpath(file))}`);
  if (permissions.network === 'deny') properties.push('PrivateNetwork=yes');
  let visited = 0;
  const walk = async dir => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++visited > 50000) throw new Error('Role boundary path enumeration exceeds bound');
      const file = safePath(join(dir, entry.name));
      const path = relative(cwd, file);
      if (['.aiwg', '.git', '.aiwg-location', 'node_modules'].includes(path) || file === artifactRoot) continue;
      // Runtime inputs must remain readable to the hook, even outside brief
      // scope. The tool hook separately denies them. They stay read-only.
      if ([context.briefPath, context.accessRole.bundlePath, context.settingsPath].includes(file)) continue;
      if (entry.isDirectory()) await walk(file);
      else {
        let canonical;
        try { canonical = relative(cwd, await realpath(file)); } catch { canonical = '../unresolved'; }
        if (!allowed(path) || !allowed(canonical)) properties.push(`InaccessiblePaths=${file}`);
        else if (permissions.sandbox === 'workspace-write') properties.push(`ReadWritePaths=${file}`);
      }
    }
  };
  await walk(cwd);
  return properties;
}
export async function prepareRoleBoundary(invocation) {
  const { checkWorkerAuthorization } = await importImpl(import.meta.url, 'serve/worker-authorization.js');
  await checkWorkerAuthorization(invocation, invocation.authorization);
  if (invocation.isolation && invocation.isolation !== 'systemd-unit') throw new Error(`Role '${invocation.accessRole.name}': systemd-unit OS boundary required`);
  const context = await checkRoleLaunchSettings(invocation);
  requireRoleIsolation(invocation.accessRole.name);
  const { prepareWorkerRoleAudit, prepareWorkerRoleReceiptPaths } = await importImpl(import.meta.url, 'roles/tool-hook.js');
  const auditPath = safePath(await realpath(await prepareWorkerRoleAudit(invocation.cwd)));
  const properties = await roleBoundaryProperties(context);
  if (context.provider === 'codex') {
    const { assertCodexRolePolicy } = await importImpl(import.meta.url, 'roles/codex.js');
    const { compileAccessRole } = await importImpl(import.meta.url, 'roles/compile.js');
    const { recheckWorkerRoleBinding } = await importImpl(import.meta.url, 'roles/worker.js');
    assertCodexRolePolicy(compileAccessRole((await recheckWorkerRoleBinding(context)).roleYaml), context.permissions);
    if (!context.hostNamespaces) throw new Error('Codex role launch requires bound host namespaces');
    const isolated = await prepareCodexRoleHome(process.env, `/run/user/${process.getuid()}`);
    properties.push(`RuntimeDirectory=${basename(isolated.home)}`, 'RuntimeDirectoryMode=0700',
      `ReadWritePaths=${safePath(isolated.home)}`, `Environment=CODEX_HOME=${safePath(isolated.home)}`,
      `Environment=AIWG_ROLE_BOUNDARY=${roleBoundaryMarker(context)}`);
    if (isolated.auth) properties.push(`BindReadOnlyPaths=${safePath(isolated.auth)}`);
  }
  const receiptPaths = await prepareWorkerRoleReceiptPaths(invocation.cwd);
  const deadline = Math.min(invocation.limits?.wallSeconds ?? NaN, invocation.health?.hardTimeoutSeconds ?? Infinity);
  if (!Number.isFinite(deadline) || deadline <= 0) throw new Error(`Role '${invocation.accessRole.name}': bounded unit runtime required`);
  return [...properties.filter(property => property !== `InaccessiblePaths=${auditPath}`), `BindPaths=${auditPath}`, `ReadWritePaths=${auditPath}`,
    ...receiptPaths.flatMap(path => [`BindPaths=${safePath(path)}`, `ReadWritePaths=${safePath(path)}`]), `RuntimeMaxSec=${deadline}s`];
}
export async function checkRoleLaunchSettings(invocation) {
  const { readRoleHookSettings } = await importImpl(import.meta.url, 'roles/launch.js');
  return readRoleHookSettings(invocation);
}
