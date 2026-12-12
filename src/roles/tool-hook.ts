// Host-classified file actions reuse role, HITL and administrative default-deny gates.
import { join, relative, resolve } from 'node:path';
import { readdir, stat } from 'node:fs/promises';
import { checkRoleAction, type RoleAction } from './action.js';
import type { CompiledAccessRole } from './compile.js';
import { canonicalHitlAction, checkHitlAuthorization } from '../policy/hitl-check.js';
import { resolveStorage, FilesystemAdapter, loadStorageConfig, resolveSubsystemRootRuntime } from '../storage/index.js';
import { formatEntry } from '../activity-log/types.js';
import { payloadDigest } from '../effects/identity.js';
import { effectSession, openLedger } from '../effects/host.js';
import { ensureLedgerDirectories } from '../effects/store.js';
import { projectAiwgWritePath, resolveProjectAiwgDir } from '../config/project-artifacts.js';
import { ensurePrivateDirectory } from '../storage/protected-files.js';
import { parseRolePatch } from './patch.js';
import { signWorkerRoleAudit } from './audit.js';

type Brief = { allowedPaths: string[]; forbiddenPaths: string[] };
type Decision = { decision: 'allow' | 'deny'; reason: string };
/** Host metadata is not an operational grant, even under a broad brief. */
export function workerRoleRuntimeForbidden(context: { cwd: string; briefPath: string; finalPath: string; accessRole: { bundlePath: string } }): string[] {
  const root = resolveProjectAiwgDir(context.cwd);
  return [context.briefPath, context.accessRole.bundlePath, `${context.finalPath}.role-*`, `${context.finalPath}.bwrap-*`,
    join(context.cwd, '.aiwg-location'), join(context.cwd, '.aiwg/aiwg.config'), join(root, 'activity.log'),
    join(root, 'effects/**'), join(root, 'security/**')].map(path => relative(context.cwd, path))
    .filter(path => path && !path.startsWith('../'));
}
export async function prepareWorkerRoleAudit(cwd: string): Promise<string> {
  const storage = await resolveStorage('activity_log', cwd);
  if (!(storage instanceof FilesystemAdapter)) throw new Error('Role OS boundary requires the existing filesystem activity log');
  await storage.append('activity.log', '');
  return resolve(await resolveSubsystemRootRuntime('activity_log', cwd, await loadStorageConfig(cwd)), 'activity.log');
}
export async function prepareWorkerRoleReceiptPaths(cwd: string): Promise<string[]> {
  const ledger = openLedger(await effectSession(cwd, 'custom'));
  await ensureLedgerDirectories(ledger.paths());
  const receipts = projectAiwgWritePath(cwd, 'effects', 'authorization');
  await ensurePrivateDirectory(receipts, 'Role receipt directory must be private');
  return [ledger.paths().root, receipts];
}
const fileTools = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'apply_patch'];
/** Never accept category, impact, approval or blast radius from a tool payload. */
export async function resolveWorkerToolAction(cwd: string, role: CompiledAccessRole, brief: Brief,
  payload: unknown, assignment = { repo: 'worker', environment: 'local', agent: 'worker' },
  inheritedAllowedPaths?: string[], verifiedCodexBoundary = false): Promise<{ decision: Decision; action?: RoleAction }> {
  const deny = (reason: string) => ({ decision: { decision: 'deny' as const, reason: `Role '${role.name}': ${reason}` } });
  const event = payload as { hook_event_name?: string; tool_name?: string; tool_input?: Record<string, unknown> };
  if (event?.hook_event_name !== 'PreToolUse' || !fileTools.includes(event.tool_name ?? '') || !event.tool_input) {
    return deny('unsupported or malformed PreToolUse action; administrative actions require their existing reviewed consumer');
  }
  let tool = event.tool_name!;
  let patchPaths: string[] | undefined;
  if (tool === 'apply_patch') {
    if (!verifiedCodexBoundary) return { ...deny('apply_patch requires the verified bwrap role boundary'),
      action: { tool: 'Edit', paths: [], blastRadius: 'medium', category: 'repo.edit' } };
    try {
      if (Object.keys(event.tool_input).length !== 1) throw new Error('ambiguous patch input');
      patchPaths = parseRolePatch(event.tool_input.command);
    }
    catch { return deny('unparseable apply_patch; no files authorized'); }
    tool = 'Edit';
  }
  const search = tool === 'Grep' || tool === 'Glob';
  const inputPath = patchPaths?.[0] ?? event.tool_input[search ? 'path' : 'file_path'] ?? (search ? cwd : undefined);
  if (typeof inputPath !== 'string' || !inputPath || inputPath.includes('\0')) return deny('missing bounded file path');
  const target = resolve(cwd, inputPath), path = relative(cwd, target);
  const paths = patchPaths?.map(file => relative(cwd, resolve(cwd, file))) ?? [path];
  const action: RoleAction = { tool, paths, blastRadius: tool === 'Read' || search ? 'low' : 'medium',
    category: tool === 'Read' || search ? 'repo.read' : paths.every(file => file.startsWith('docs/')) ? 'docs.edit' : 'repo.edit' };
  if (search) {
    // Search tools traverse directories. Authorize every candidate, including
    // excluded descendants, rather than blessing only the starting directory.
    const paths: string[] = [];
    let visited = 0;
    const walk = async (file: string): Promise<void> => {
      if (++visited > 10000) throw new Error('search scope exceeds enumeration bound');
      const info = await stat(file);
      if (info.isDirectory()) for (const child of await readdir(file, { withFileTypes: true })) {
        if (child.isSymbolicLink()) throw new Error('search scope contains a symlink');
        await walk(resolve(file, child.name));
      }
      else paths.push(relative(cwd, file));
    };
    // First check the lexical/canonical root with a sentinel to prevent even
    // enumerating outside a path ceiling. Empty searches do not acquire scope.
    const rootCheck = await checkRoleAction(cwd, role, { ...action, paths: [path ? `${path}/__aiwg_scope__` : '__aiwg_scope__'] }, brief);
    if (rootCheck.decision === 'deny') return { decision: { ...rootCheck, decision: 'deny' }, action };
    try { await walk(target); } catch { return deny('search scope cannot be safely enumerated'); }
    if (!paths.length) return deny('empty search scope cannot establish an authorized action');
    action.paths = paths;
  }
  const scoped = await checkRoleAction(cwd, role, action, brief);
  if (scoped.decision === 'deny') return { decision: scoped, action };
  if (inheritedAllowedPaths) {
    const inherited = await checkRoleAction(cwd, role, action, { ...brief, allowedPaths: inheritedAllowedPaths });
    if (inherited.decision === 'deny') return { decision: inherited, action };
  }
  const descriptor = await canonicalHitlAction(cwd, { category: action.category!, resources: action.paths,
    repo: assignment.repo, environment: assignment.environment, actor: assignment.agent,
    inputDigest: payloadDigest(JSON.stringify(event.tool_input)), reversible: true, impact: action.blastRadius });
  // Canonical classification upgrades policy/secret paths. No generic hook may
  // consume an administrative grant on behalf of a model-supplied action.
  const classified = descriptor as { category: string; resources: string[] } | null;
  if (!classified || classified.category !== action.category
    || action.category === 'docs.edit' && classified.resources.some(path => !path.startsWith('docs/'))) return deny('protected action requires its existing reviewed consumer');
  const gate = await checkHitlAuthorization(cwd, descriptor, { accessRole: { role, brief } });
  return { decision: gate.decision === 'auto-authorized' && scoped.decision === 'allow'
    ? { decision: 'allow', reason: `Role '${role.name}': within role and brief; ${gate.reason}` }
    : { decision: 'deny', reason: `Role '${role.name}': ${scoped.decision === 'escalate' ? scoped.reason : gate.reason}; approval required` }, action };
}

/** All levels retain decisions. Detail increases without recording tool input
 * contents (which can contain credentials). Audit failure must block the call. */
export async function auditWorkerToolDecision(cwd: string, role: CompiledAccessRole, decision: Decision,
  action?: RoleAction, runDigest?: string, signed = false): Promise<void> {
  const storage = await resolveStorage('activity_log', cwd);
  if (!storage.append) throw new Error(`Role '${role.name}': atomic activity audit unavailable`);
  const record = { role: role.name, roleDigest: role.digest, level: role.auditLevel, ...decision, ...(runDigest ? { runDigest } : {}),
    ...(role.auditLevel !== 'minimal' && action ? { tool: action.tool, paths: action.paths } : {}),
    ...(role.auditLevel === 'verbose' && action ? { blastRadius: action.blastRadius, category: action.category } : {}) };
  await storage.append('activity.log', '\n' + formatEntry({ timestamp: new Date(), operation: 'query',
    summary: `Role '${role.name}' tool authorization: ${decision.decision}` }) + '\naiwg-role-decision: ' + JSON.stringify(record) + '\n');
  if (signed) await signWorkerRoleAudit(cwd, record);
}
