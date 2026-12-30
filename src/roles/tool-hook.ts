// Host-classified file actions reuse role, HITL and administrative default-deny gates.
import { join, relative, resolve } from 'node:path';
import { readdir, realpath, stat } from 'node:fs/promises';
import { acquireDirectoryLock } from '../artifacts/prebuilt-build-lock.js';
import { checkRoleAction, type RoleAction } from './action.js';
import type { CompiledAccessRole } from './compile.js';
import { canonicalHitlAction, checkHitlAuthorization } from '../policy/hitl-check.js';
import { loadHitlLayers } from '../policy/hitl-config.js';
import { resolveStorage, FilesystemAdapter, loadStorageConfig, resolveSubsystemRootRuntime } from '../storage/index.js';
import { formatEntry } from '../activity-log/types.js';
import { payloadDigest } from '../effects/identity.js';
import { AUDIT_CLEANUP_MS, withAuditSigningOperation } from '../effects/key-source-operation.js';
import { effectSession, openLedger } from '../effects/host.js';
import { ensureLedgerDirectories, resolveLedgerPaths, withRoleLedgerLocks } from '../effects/store.js';
import { projectAiwgWritePath, resolveProjectAiwgDir } from '../config/project-artifacts.js';
import { ensurePrivateDirectory } from '../storage/protected-files.js';
import { parseRolePatch } from './patch.js';
import { signWorkerRoleAudit } from './audit.js';
import { fileTools, toolFileTarget, type PreToolEvent } from './tool-input.js';

type Brief = { allowedPaths: string[]; forbiddenPaths: string[] };
type Decision = { decision: 'allow' | 'deny'; reason: string };

async function roleHookLocks(cwd: string, usesHitl: boolean, signal?: AbortSignal): Promise<string[]> {
  // Bundle and audit use cwd. HITL receipts can belong to an enclosing project.
  const roots = new Set([cwd]);
  if (usesHitl) roots.add((await loadHitlLayers(cwd)).projectDir);
  const locks = new Set<string>();
  for (const root of roots) {
    signal?.throwIfAborted();
    const paths = resolveLedgerPaths(root, 'custom');
    await ensureLedgerDirectories(paths);
    locks.add(join(await realpath(paths.locks), 'role-hook.lock'));
  }
  return [...locks].sort();
}

const CHANNEL_MS = 17_000;
const REPLY_MS = 500;

/** Outermost only: verification, authorization-index and writer locks all run inside. */
export async function withRoleHookLock<T>(cwd: string, signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>, requestDeadline = Date.now() + CHANNEL_MS, usesHitl = true): Promise<T> {
  signal?.throwIfAborted();
  // Root resolution, retries and signing share one channel deadline.
  const signingEnd = Math.min(requestDeadline, Date.now() + CHANNEL_MS) - REPLY_MS;
  const deadline = signingEnd - AUDIT_CLEANUP_MS;
  const retry = Symbol('roots changed');
  let ordered = await roleHookLocks(cwd, usesHitl, signal);
  async function enter(index: number): Promise<T | typeof retry> {
    signal?.throwIfAborted();
    if (index === ordered.length) {
      const current = await roleHookLocks(cwd, usesHitl, signal);
      const now = Date.now();
      if (now >= deadline) throw new Error('Timed out waiting for the role hook lock');
      if (current.length !== ordered.length || current.some((path, i) => path !== ordered[i])) {
        ordered = current;
        return retry;
      }
      // A signing deadline can win its race while a ledger commit is
      // unwinding. Keep both locks until the protected work has settled.
      let pending: Promise<T> | undefined;
      try {
        return await withRoleLedgerLocks(ordered, () =>
          withAuditSigningOperation(active => pending = work(active), undefined, signal, signingEnd - now));
      } finally { await pending?.catch(() => {}); }
    }
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) throw new Error('Timed out waiting for the role hook lock');
    const release = await acquireDirectoryLock(ordered[index], { timeoutMs, pollMs: 20, reclaimDeadOwner: true, signal });
    try { return await enter(index + 1); }
    finally { await release(); }
  }
  for (;;) {
    const result = await enter(0);
    if (result !== retry) return result;
  }
}

/** Host metadata is not an operational grant, even under a broad brief. */
export function workerRoleRuntimeForbidden(context: { cwd: string; briefPath: string; finalPath: string; accessRole: { bundlePath: string } },
  { includeSiblingPatterns = true } = {}): string[] {
  const root = resolveProjectAiwgDir(context.cwd);
  const local = [context.briefPath, context.accessRole.bundlePath, `${context.finalPath}.role-*`, `${context.finalPath}.bwrap-*`,
    ...['.last-message', '.stdout', '.stderr', '.worker-brief', '.scope-records.jsonl'].map(suffix => context.finalPath + suffix),
    join(context.cwd, '.aiwg-location'), join(context.cwd, '.aiwg/aiwg.config'), join(root, 'activity.log'),
    join(root, 'effects/**'), join(root, 'security/**')].map(path => relative(context.cwd, path))
    .filter(path => path && !path.startsWith('../'));
  // The workspace walker checks sibling names directly so these unanchored
  // globs do not prevent compaction of every unrelated workspace subtree.
  if (!includeSiblingPatterns) return local;
  const hash = '?'.repeat(64);
  return [...local, `**/.shell-${hash}`, `**/.shell-${hash}/**`, `**/*.bwrap-${hash}.args`,
    `**/*.role-${hash}.json`, '**/*.scope-records.jsonl', '**/*.launch-owner'];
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
export function isWorkerFileEvent(event?: PreToolEvent): event is PreToolEvent & { tool_name: string; tool_input: Record<string, unknown> } {
  return event?.hook_event_name === 'PreToolUse' && fileTools.includes(event.tool_name ?? '') && !!event.tool_input;
}
/** Never accept category, impact, approval or blast radius from a tool payload. */
export async function resolveWorkerToolAction(cwd: string, role: CompiledAccessRole, brief: Brief,
  payload: unknown, assignment = { repo: 'worker', environment: 'local', agent: 'worker' },
  inheritedAllowedPaths?: string[], verifiedCodexBoundary = false, signal?: AbortSignal): Promise<{ decision: Decision; action?: RoleAction }> {
  const deny = (reason: string) => ({ decision: { decision: 'deny' as const, reason: `Role '${role.name}': ${reason}` } });
  const event = payload as PreToolEvent;
  if (!isWorkerFileEvent(event)) {
    return deny('unsupported or malformed PreToolUse action; administrative actions require their existing reviewed consumer');
  }
  let tool = event.tool_name;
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
  const parsed = toolFileTarget(cwd, tool, event.tool_input, patchPaths);
  if (!parsed) return deny('missing bounded file path');
  const { search, target, path, paths } = parsed;
  const action: RoleAction = { tool, paths, blastRadius: tool === 'Read' || search ? 'low' : 'medium',
    category: tool === 'Read' || search ? 'repo.read' : paths.every(file => file.startsWith('docs/')) ? 'docs.edit' : 'repo.edit' };
  if (search) {
    // Search tools traverse directories. Authorize every candidate, including
    // excluded descendants, rather than blessing only the starting directory.
    const paths: string[] = [];
    let visited = 0;
    const walk = async (file: string): Promise<void> => {
      signal?.throwIfAborted();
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
  signal?.throwIfAborted();
  const gate = await checkHitlAuthorization(cwd, descriptor, { accessRole: { role, brief } });
  const refusal = scoped.decision === 'escalate' ? scoped.reason.replace(`Role '${role.name}': `, '') : gate.reason;
  const missing = refusal.includes('missing grant: ') ? '' : `; missing grant: ${action.category}`;
  return { decision: gate.decision === 'auto-authorized' && scoped.decision === 'allow'
    ? { decision: 'allow', reason: `Role '${role.name}': within role and brief; ${gate.reason}` }
    : { decision: 'deny', reason: `Role '${role.name}': ${refusal}${missing}; approval required` }, action };
}

/** All levels retain decisions. Detail increases without recording tool input
 * contents (which can contain credentials). Audit failure must block the call. */
export async function auditWorkerToolDecision(cwd: string, role: CompiledAccessRole, decision: Decision,
  action?: RoleAction, runDigest?: string, signed = false, signal?: AbortSignal): Promise<void> {
  const storage = await resolveStorage('activity_log', cwd);
  if (!storage.append) throw new Error(`Role '${role.name}': atomic activity audit unavailable`);
  const record = { role: role.name, roleDigest: role.digest, level: role.auditLevel, ...decision, ...(runDigest ? { runDigest } : {}),
    ...(role.auditLevel !== 'minimal' && action ? { tool: action.tool, paths: action.paths } : {}),
    ...(role.auditLevel === 'verbose' && action ? { blastRadius: action.blastRadius, category: action.category } : {}) };
  signal?.throwIfAborted();
  // Retain denials even if signing fails. Only publish allows after signing.
  if (signed && decision.decision === 'allow') await signWorkerRoleAudit(cwd, record);
  signal?.throwIfAborted();
  await storage.append('activity.log', '\n' + formatEntry({ timestamp: new Date(), operation: 'query',
    summary: `Role '${role.name}' tool authorization: ${decision.decision}` }) + '\naiwg-role-decision: ' + JSON.stringify(record) + '\n', signal);
  if (signed && decision.decision === 'deny') {
    signal?.throwIfAborted();
    await signWorkerRoleAudit(cwd, record);
  }
}
