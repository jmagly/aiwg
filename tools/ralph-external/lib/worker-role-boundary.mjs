// The live-probed verifier backend owns namespaces; the user unit owns lifecycle.
import { readFile, realpath, writeFile, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importImpl } from '../../_resolve-impl.mjs';
import { probeVerificationIsolationCapabilities, missingRequiredCapabilities } from './verification-isolation.mjs';
import { roleMountPath, wrapBwrapVerification } from './verification-bwrap.mjs';
import { roleEnvironment, roleWorkspaceGrants, roleRuntimeGrants, roleSocketMasks, roleSystemGrants, roleVendorAuthGrants, roleGrantIsHidden } from './worker-role-grants.mjs';
import { roleBoundaryMarker } from './worker-role-boundary-check.mjs';
import { ROLE_SOCKET_SOURCE, ROLE_SOCKET_TARGET } from './worker-role-channel.mjs';
import { ROLE_PROXY_SOURCE, ROLE_PROXY_TARGET, requireDirectRoleEgress } from './worker-role-network-policy.mjs';
import { leaseRoleArguments } from './worker-role-lifecycle.mjs';

const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export function requireRoleIsolation(name, probe = probeVerificationIsolationCapabilities) {
  const capabilities = probe({ force: true });
  const missing = missingRequiredCapabilities(capabilities);
  if (capabilities.backend !== 'bwrap' || missing.length) throw Object.assign(new Error(`Role '${name}': ISOLATION_UNAVAILABLE: ${capabilities.reason}; bwrap required; missing ${missing.join(', ')}`), { code: 'ISOLATION_UNAVAILABLE' });
  return capabilities;
}
export async function roleBoundaryProperties(context) {
  return roleWorkspaceGrants(context);
}
export async function prepareRoleBoundary(invocation, { argv: command = invocation.argv, inputPaths = [], env = process.env, envNames = invocation.envNames } = {}) {
  const { checkWorkerAuthorization } = await importImpl(import.meta.url, 'serve/worker-authorization.js');
  await checkWorkerAuthorization(invocation, invocation.authorization);
  if (invocation.isolation && invocation.isolation !== 'systemd-unit') throw new Error(`Role '${invocation.accessRole.name}': systemd-unit OS boundary required`);
  const context = await checkRoleLaunchSettings(invocation);
  if (context.permissions.network === 'deny') process.stderr.write(`Role '${context.accessRole.name}': network denied includes the vendor model endpoint; real model calls cannot run (no vendor exception)\n`);
  else requireDirectRoleEgress({ ...process.env, ...env });
  requireRoleIsolation(invocation.accessRole.name);
  const { recheckWorkerRoleBinding } = await importImpl(import.meta.url, 'roles/worker.js');
  const bundle = await recheckWorkerRoleBinding(context); // Includes current revocations on the host.
  if (!context.hostNamespaces || !Array.isArray(context.hiddenAuthorityPaths) || context.verifiedBundleDigest !== context.accessRole.bundleDigest) throw new Error('Role launch requires bound host namespaces, protected authority paths and host-verified bundle digest');
  if (context.provider === 'codex') {
    const { assertCodexRolePolicy } = await importImpl(import.meta.url, 'roles/codex.js');
    const { compileAccessRole } = await importImpl(import.meta.url, 'roles/compile.js');
    assertCodexRolePolicy(compileAccessRole(bundle.roleYaml), context.permissions);
  }
  const deadline = Math.min(invocation.limits?.wallSeconds ?? NaN, invocation.health?.hardTimeoutSeconds ?? Infinity);
  if (!Number.isFinite(deadline) || deadline <= 0) throw new Error(`Role '${invocation.accessRole.name}': bounded unit runtime required`);
  const { prepareWorkerRoleAudit, prepareWorkerRoleReceiptPaths } = await importImpl(import.meta.url, 'roles/tool-hook.js');
  const audit = await realpath(await prepareWorkerRoleAudit(invocation.cwd));
  const receipts = await prepareWorkerRoleReceiptPaths(invocation.cwd);
  const environment = env, home = homedir();
  const inputEnvironment = { ...process.env, ...environment };
  const workspace = await roleWorkspaceGrants({ ...context, hostRecordPaths: [audit, ...receipts, `${context.finalPath}.scope-records.jsonl`] });
  if (context.provider === 'claude') {
    let count = 0;
    for (const grant of workspace.grants) if (grant.writable && (await lstat(grant.source)).isFile()) count++;
    if (count) process.stderr.write(`Role '${context.accessRole.name}': Claude has ${count} single-file writable grants; Edit requires a sibling temporary file and may fail with EROFS; grants remain unchanged\n`);
  }
  const runtime = await roleRuntimeGrants(command[0], inputEnvironment, context.provider);
  const hidden = context.hiddenAuthorityPaths.map(roleMountPath);
  // Optional system inputs (e.g. resolved /etc/resolv.conf under /run/systemd)
  // never restore an authority source through a different target spelling.
  const system = (await roleSystemGrants()).filter(grant => !roleGrantIsHidden(grant, hidden, { system: true }));
  const grants = [...system, ...workspace.grants, ...runtime.grants];
  const immutable = [];
  for (const input of [context.briefPath, context.accessRole.bundlePath, context.settingsPath, ...inputPaths]) immutable.push({ source: await realpath(input), target: input });
  // Capture owners reserve these exact files before launch; no parent write grant.
  const outputs = [context.finalPath];
  if (context.provider === 'codex') outputs.push(`${context.finalPath}.last-message`);
  for (const target of outputs) {
    try {
      const info = await lstat(target);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('Unsafe role output capture');
      grants.push({ source: await realpath(target), target, writable: true });
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  // Legacy projects retain read-only configuration. Adopted authority stays hidden;
  // the sandbox hook uses its pinned context and asks the host for policy decisions.
  for (const input of [`${context.cwd}/.aiwg/aiwg.config`, `${context.cwd}/.aiwg-location`]) {
    if (roleGrantIsHidden({ source: input, target: input }, hidden)) continue;
    try {
      if ((await lstat(input)).isFile()) {
        const grant = { source: await realpath(input), target: input };
        if (!roleGrantIsHidden(grant, hidden)) immutable.push(grant);
      }
    }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  // Records remain host-only, even for Bash-capable roles.
  grants.push(...immutable, ...await roleVendorAuthGrants(context.provider, inputEnvironment, home));
  const records = [audit, ...receipts, `${context.finalPath}.scope-records.jsonl`];
  for (const grant of grants) if (records.some(path => grant.source === path || grant.source.startsWith(`${path}/`)
    || path.startsWith(`${grant.source}/`) || grant.target === path || grant.target.startsWith(`${path}/`) || path.startsWith(`${grant.target}/`))) {
    throw new Error('Role grant overlaps host audit or receipt records');
  }
  for (const grant of grants.slice(system.length)) if (roleGrantIsHidden(grant, hidden)) {
    throw new Error('Role grant overlaps a private key, credential directory or SSH/GPG home');
  }
  const roleProfile = { marker: roleBoundaryMarker(context), grants, recordDirectories: [dirname(audit), ...receipts],
    directories: [...workspace.directories, `${home}/.codex`, `${home}/.claude`, `${home}/.config`, `${home}/.cache`, `${home}/.local/share/muse`],
    sockets: await roleSocketMasks(grants), hidden, denyNetwork: context.permissions.network === 'deny',
    environment: roleEnvironment({ ...context, envNames }, environment, home) };
  // The host parent replaces only this source after verifying the argument fd.
  // Add it after socket scanning: exactly this launch socket is not masked.
  grants.push({ source: ROLE_SOCKET_SOURCE, target: ROLE_SOCKET_TARGET });
  const vendorArgv = [runtime.executable, ...command.slice(1)];
  const executor = fileURLToPath(new URL('./worker-role-exec.mjs', import.meta.url));
  if (context.provider === 'codex' && vendorArgv.includes('exec')) {
    // Public argv keeps its native sandbox. Disable nesting only in the
    // verified, content-addressed payload consumed by this host executor.
    const { assertOperatorWorkerNativeArgv } = await importImpl(import.meta.url, 'models/worker-invocation-policy.js');
    const { workerRoleBoundary } = await importImpl(import.meta.url, 'models/worker-role-runtime.mjs');
    const index = vendorArgv.indexOf('-s');
    if (index < 0 || vendorArgv[index + 1] !== context.permissions.sandbox) throw new Error('Codex role native sandbox changed');
    vendorArgv[index + 1] = 'danger-full-access';
    const network = vendorArgv.indexOf('sandbox_workspace_write.network_access=false');
    if (network > 0 && vendorArgv[network - 1] === '-c') vendorArgv.splice(network - 1, 2);
    assertOperatorWorkerNativeArgv({ provider: 'codex' }, vendorArgv, invocation.selected, context.permissions,
      { executor, boundary: workerRoleBoundary(), roleName: context.accessRole.name, bundleDigest: context.accessRole.bundleDigest });
  }
  if (context.permissions.network !== 'deny') grants.push({ source: ROLE_PROXY_SOURCE, target: ROLE_PROXY_TARGET });
  const argv = wrapBwrapVerification([process.execPath, fileURLToPath(new URL('./worker-role-network-launch.mjs', import.meta.url)),
    ...(context.permissions.network === 'deny' ? ['--deny-network'] : []), ...vendorArgv], { cwd: context.cwd, home, roleProfile });
  if (argv.indexOf('--') > 8900) throw new Error(`Role '${context.accessRole.name}': ROLE_GRANT_LIMIT: installed bwrap argument ceiling; large per-file role workspaces are unavailable`);
  // systemd does not pass client fds to services. A tiny host bootstrap opens the
  // content-addressed argument file once and gives that same fd to bwrap --args.
  const bytes = Buffer.from(argv.slice(1).join('\0') + '\0');
  const hash = digest(bytes), path = `${context.finalPath}.bwrap-${hash.slice(7)}.args`;
  try { await writeFile(path, bytes, { flag: 'wx', mode: 0o400 }); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !(await readFile(path)).equals(bytes)) throw new Error('Role bwrap argument binding changed');
  }
  leaseRoleArguments(path);
  return { properties: [`RuntimeMaxSec=${deadline}s`, 'KillMode=control-group', 'ExitType=cgroup'],
    argv: [process.execPath, executor, path, hash,
      Buffer.from(JSON.stringify(context)).toString('base64')],
    argumentPath: path, argumentDigest: hash, grants };
}
export async function checkRoleLaunchSettings(invocation) {
  const { readRoleHookSettings } = await importImpl(import.meta.url, 'roles/launch.js');
  return readRoleHookSettings(invocation);
}
