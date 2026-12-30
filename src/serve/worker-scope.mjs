// Parse optional brief scope and compare literal Git paths against its globs.
import { spawnSync } from 'node:child_process';
import { matchesGlob, relative, isAbsolute } from 'node:path';
import { parseDocument } from 'yaml';
import { captureScopeSnapshot, fingerprintScopePath, sameScopeFingerprint, snapshotBudget } from './worker-scope-snapshot.mjs';
import { readScopeRecordFiles } from './worker-scope-records.mjs';

export const workerRuntimeExcludes = ['.handoff/**', '.aiwg/effects/**'];
const fields = ['allowedPaths', 'forbiddenPaths', 'runtimeExcludes', 'scopePolicy'];

export function readWorkerScope(brief) {
  const text = Buffer.isBuffer(brief) ? brief.toString('utf8') : String(brief ?? '');
  // Scope is opt-in through a YAML frontmatter block, never prose matching.
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!frontmatter) return null;
  const document = parseDocument(frontmatter[1], { uniqueKeys: true });
  if (!fields.some(field => document.has(field))) return null;
  if (document.errors.length) throw new Error('Invalid worker brief frontmatter');
  const data = document.toJS({ maxAliasCount: 0 });
  if (!Object.hasOwn(data, 'allowedPaths')) throw new Error('Worker scope requires allowedPaths');
  const scope = { scopePolicy: Object.hasOwn(data, 'scopePolicy') ? data.scopePolicy : 'warn' };
  if (!['warn', 'reject'].includes(scope.scopePolicy)) throw new Error('scopePolicy must be warn or reject');
  for (const field of fields.slice(0, 3)) {
    const value = Object.hasOwn(data, field) ? data[field] : [];
    if (!Array.isArray(value) || value.length > 256 || value.some(pattern => typeof pattern !== 'string'
      || !pattern || pattern.length > 1024 || pattern.startsWith('/') || pattern.startsWith('!')
      || pattern.includes('\\') || pattern.includes('\0') || pattern.split('/').some(part => part === '..' || part === '.'))) {
      throw new Error(`${field} must contain bounded relative POSIX globs without traversal or negation`);
    }
    scope[field] = value;
  }
  return scope;
}

function git(cwd, args) {
  const result = spawnSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.filemode=true', ...args], {
    cwd, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  });
  if (result.error || result.status !== 0) throw new Error('Worker scope Git inspection failed');
  return result.stdout;
}

function changedPaths(cwd, baseRevision) {
  // No rename folding; ignored files remain visible even after .gitignore edits.
  const tracked = git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', baseRevision, '--']);
  const untracked = git(cwd, ['ls-files', '--others', '-z']);
  return [...new Set((tracked + untracked).split('\0').filter(Boolean).map(filename => filename.replace(/\/$/, '')))].sort();
}

const matches = (filename, patterns) => patterns.some(pattern => matchesGlob(filename, pattern));

function runtimePredicate(scope, receipts = []) {
  const files = new Set([...scope.runtimeFiles ?? [], ...receipts]);
  // Literal subtree exclusions include dotfiles that matchesGlob otherwise skips.
  const prefixes = scope.runtimeExcludes.filter(pattern => pattern.endsWith('/**') && !/[*?[\]{}()]/.test(pattern.slice(0, -3)))
    .map(pattern => pattern.slice(0, -2));
  return filename => files.has(filename) || prefixes.some(prefix => filename.startsWith(prefix))
    || matches(filename, scope.runtimeExcludes);
}

export function captureWorkerScope(brief, cwd, runtimePaths = []) {
  const scope = readWorkerScope(brief);
  if (!scope) return null;
  if (git(cwd, ['rev-parse', '--show-toplevel']).trim() !== cwd) throw new Error('Scoped worker cwd must be the Git worktree root');
  const baseRevision = git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  const runtimeExcludes = [...workerRuntimeExcludes, ...scope.runtimeExcludes];
  // Launcher-owned exact output names are literal, even when they contain glob characters.
  const runtimeFiles = runtimePaths.map(filename => relative(cwd, filename))
    .filter(filename => filename && !filename.startsWith('../') && !isAbsolute(filename));
  const captured = { ...scope, baseRevision, runtimeExcludes, runtimeFiles: [...runtimeFiles, '.handoff', '.aiwg/effects'] };
  try { captured.snapshot = captureScopeSnapshot(cwd, changedPaths(cwd, baseRevision), runtimePredicate(captured)); }
  catch (error) { captured.scopeCheckError = error.message; }
  return captured;
}

export function inspectWorkerScope(scope, cwd) {
  if (!scope) return {};
  if (scope.scopeCheckError) return { scopePolicy: scope.scopePolicy, scopeViolations: [],
    acceptableForIntegration: false, scopeCheckError: scope.scopeCheckError };
  let scopeViolations = [], scopeCheckError;
  try {
    if (!/^[a-f0-9]{40,64}$/.test(scope.baseRevision)) throw new Error('Missing scope base revision');
    if (git(cwd, ['rev-parse', '--show-toplevel']).trim() !== cwd) throw new Error('Worker scope Git inspection failed');
    // Include snapshot paths even if the worker restored their base-commit bytes.
    const changed = [...new Set([...changedPaths(cwd, scope.baseRevision), ...Object.keys(scope.snapshot ?? {})])].sort();
    const budget = snapshotBudget();
    const excluded = runtimePredicate(scope, readScopeRecordFiles(scope, cwd));
    scopeViolations = changed.flatMap(filename => {
      if (excluded(filename)) return [];
      if (Object.hasOwn(scope.snapshot ?? {}, filename)
        && sameScopeFingerprint(scope.snapshot[filename], fingerprintScopePath(cwd, filename, budget, excluded))) return [];
      const reason = matches(filename, scope.forbiddenPaths) ? 'forbidden-path'
        : !matches(filename, scope.allowedPaths) ? 'outside-allowed-paths' : null;
      return reason ? [{ path: filename, reason }] : [];
    });
  } catch (error) { scopeCheckError = error.message; }
  const hardError = scopeCheckError && !['Missing scope base revision', 'Worker scope Git inspection failed'].includes(scopeCheckError);
  const acceptableForIntegration = !hardError && (scope.scopePolicy !== 'reject' || !scopeCheckError && scopeViolations.length === 0);
  return { scopePolicy: scope.scopePolicy, scopeViolations, acceptableForIntegration,
    ...(scopeCheckError ? { scopeCheckError } : {}) };
}
