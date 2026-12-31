// Claude command hook contract: JSON stdin; permissionDecision JSON stdout.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { importImpl } from '../../_resolve-impl.mjs';
import { verifyRunningRoleBoundary } from './worker-role-boundary-check.mjs';
import { requestRoleDecision } from './worker-role-channel.mjs';

const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export async function readRoleHookContext(encoded, expected) {
  if (typeof encoded !== 'string' || encoded.length > 262144 || digest(encoded) !== expected) throw new Error('Role hook context digest mismatch');
  const context = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  const { workerRoleRuntimeBinding } = await importImpl(import.meta.url, 'models/worker-role-runtime.mjs');
  const runtime = workerRoleRuntimeBinding();
  if (runtime.digest !== context.runtimeDigest || runtime.scriptDigest !== context.scriptDigest) throw new Error(`Role '${context.accessRole.name}': hook changed after qualification`);
  return context;
}
export async function runWorkerRoleHook(context, payload, { host = false, signal, deadline } = {}) {
  signal?.throwIfAborted();
  const { normalizeRoleHookPayload } = await importImpl(import.meta.url, 'models/worker-role-vendors.mjs');
  payload = normalizeRoleHookPayload(context.provider ?? 'claude', payload);
  if (!host) return decideWorkerRoleHook(context, payload, host, signal);
  const { withRoleScopeRecords } = await importImpl(import.meta.url, 'roles/scope-records.js');
  const { withRoleHookLock, isWorkerFileEvent } = await importImpl(import.meta.url, 'roles/tool-hook.js');
  return withRoleHookLock(context.cwd, signal, active =>
    withRoleScopeRecords(context.finalPath, () => decideWorkerRoleHook(context, payload, host, active)), deadline, isWorkerFileEvent(payload));
}
async function decideWorkerRoleHook(context, payload, host, signal) {
  const { roleHookWireOutput } = await importImpl(import.meta.url, 'models/worker-role-vendors.mjs');
  const { recheckWorkerRoleBinding } = await importImpl(import.meta.url, 'roles/worker.js');
  const { compileAccessRole, blastRadii } = await importImpl(import.meta.url, 'roles/compile.js');
  const { readWorkerScope } = await importImpl(import.meta.url, 'serve/worker-scope.mjs');
  const { resolveWorkerToolAction, auditWorkerToolDecision, workerRoleRuntimeForbidden } = await importImpl(import.meta.url, 'roles/tool-hook.js');
  let role;
  let result;
  try {
    const verifiedBoundary = host || await verifyRunningRoleBoundary(context);
    const bundle = await recheckWorkerRoleBinding(context);
    role = compileAccessRole(bundle.roleYaml);
    if (role.digest !== context.accessRole.digest || role.name !== context.accessRole.name) throw new Error('host-verified role changed');
    const auditLevels = ['minimal', 'standard', 'verbose'];
    if (auditLevels.indexOf(context.permissions.auditLevel) > auditLevels.indexOf(role.auditLevel)) role.auditLevel = context.permissions.auditLevel;
    if (context.permissions.blastRadiusCeiling && blastRadii.indexOf(context.permissions.blastRadiusCeiling) < blastRadii.indexOf(role.blastRadiusCeiling)) role.blastRadiusCeiling = context.permissions.blastRadiusCeiling;
    role.gates = [...new Set([...role.gates, ...context.permissions.gateRequiredFor ?? []])];
    role.hitlCategories = role.hitlCategories.filter(category => !context.permissions.hitlCategories || context.permissions.hitlCategories.includes(category));
    const bytes = await readFile(context.briefPath);
    if (digest(bytes) !== context.briefDigest) throw new Error('brief changed after resolution');
    const brief = readWorkerScope(bytes);
    if (brief?.scopePolicy !== 'reject') throw new Error('enforced brief unavailable');
    // Preserve inherited execution restrictions alongside the signed role.
    role.permissions.allowTools = role.permissions.allowTools.filter(tool => !context.permissions.allowTools || context.permissions.allowTools.includes(tool));
    role.permissions.denyTools = [...new Set([...role.permissions.denyTools, ...context.permissions.denyTools ?? []])];
    if (context.permissions.sandbox === 'read-only') role.permissions.denyTools.push('Write', 'Edit', 'MultiEdit');
    brief.forbiddenPaths.push(...context.permissions.forbiddenPaths ?? []);
    const { workerRuntimeExcludes } = await importImpl(import.meta.url, 'serve/worker-scope.mjs');
    brief.forbiddenPaths.push(...workerRuntimeExcludes);
    brief.forbiddenPaths.push(...workerRoleRuntimeForbidden(context));
    let verifiedCodexBoundary = false;
    if (context.provider === 'codex') {
      const { assertCodexRolePolicy, codexCommandDecision } = await importImpl(import.meta.url, 'roles/codex.js');
      assertCodexRolePolicy(role, context.permissions);
      verifiedCodexBoundary = verifiedBoundary;
      if (payload?.hook_event_name === 'PreToolUse' && payload.tool_name === 'Bash') result = codexCommandDecision(role, payload.tool_input);
    }
    signal?.throwIfAborted();
    result ??= await resolveWorkerToolAction(context.cwd, role, brief, payload, context.accessRole.assignment,
      context.permissions.inheritedAllowedPaths, verifiedCodexBoundary, signal);
  } catch (error) {
    const prefix = `Role '${context.accessRole.name}': `;
    const reason = error.message?.startsWith(prefix) ? error.message : prefix + error.message;
    result = { decision: { decision: 'deny', reason } };
  }
  // Even verification refusals are recorded; unauthenticated input never sets
  // the audit level. The launch context pins that compiled level.
  role ??= { name: context.accessRole.name, digest: context.accessRole.digest, auditLevel: context.permissions.auditLevel ?? 'verbose' };
  signal?.throwIfAborted();
  await auditWorkerToolDecision(context.cwd, role, result.decision, result.action, digest(context.finalPath), host, signal);
  signal?.throwIfAborted();
  return host ? result.decision : roleHookWireOutput(context.provider ?? 'claude', result.decision);
}
export async function workerRoleHookCommand(args, input = process.stdin, output = process.stdout, errors = process.stderr) {
  let roleName = 'unknown';
  const deadline = setTimeout(() => { errors.write(`Role '${roleName}': authorization hook deadline exceeded\n`); process.exit(2); }, 20_000);
  deadline.unref();
  try {
    const context = await readRoleHookContext(args[0], args[1]);
    roleName = context.accessRole.name;
    await verifyRunningRoleBoundary(context);
    let bytes = 0;
    const chunks = [];
    for await (const chunk of input) {
      if ((bytes += chunk.length) > 262144) throw new Error('Role hook input exceeds bound');
      chunks.push(Buffer.from(chunk));
    }
    const decision = await requestRoleDecision(Buffer.concat(chunks));
    const { roleHookWireOutput } = await importImpl(import.meta.url, 'models/worker-role-vendors.mjs');
    output.write(JSON.stringify(roleHookWireOutput(context.provider ?? 'claude', decision)) + '\n');
    return 0;
  } catch (error) {
    // Claude's documented blocking exit code; never fail open on an audit error.
    errors.write(`Role '${roleName}': tool action refused: ${error.message}\n`); return 2;
  } finally { clearTimeout(deadline); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await workerRoleHookCommand(process.argv.slice(2));
