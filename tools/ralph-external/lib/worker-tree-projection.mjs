// Project worker dispatch inputs with content receipts; never replace operator drift.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const runtimeExcludes = ['/.aiwg/effects/', '/.aiwg/installation.json', '/.aiwg/.aiwg-manifest.json',
  '/.aiwg/receipts/providers/', '/.handoff/', '/.aiwg/aiwg.config', '/models.json'];

export function validateReceipt(receipt) {
  const names = ['.aiwg/aiwg.config', 'models.json'];
  // Receipts written before #4637 have no repo: those trees were always created in the control repository.
  const repo = receipt.repo ?? receipt.control;
  if (typeof repo !== 'string' || !path.isAbsolute(repo) || !/^[a-f0-9]{40}$/.test(receipt.base)
    || receipt.version !== 1 || typeof receipt.ready !== 'boolean' || !Array.isArray(receipt.files)
    || receipt.files.length !== names.length || receipt.files.some((file, index) =>
      file.relative !== names[index] || typeof file.content !== 'string' || digest(file.content) !== file.digest
      || file.before !== null && !/^[a-f0-9]{64}$/.test(file.before) || typeof file.tracked !== 'boolean')) {
    throw new Error('preparation receipt drift; retained worktree');
  }
}

export async function readRegular(filename) {
  // Check ancestors too: a projected path must never follow an operator's symlink.
  for (let p = filename; ; p = path.dirname(p)) {
    try {
      const stat = await lstat(p);
      if (stat.isSymbolicLink()) throw new Error(`symlink drift: ${p}`);
      if (p === filename && (!stat.isFile() || stat.nlink !== 1)) throw new Error(`file drift: ${p}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (p === path.dirname(p)) break;
  }
  try { return await readFile(filename, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function sourceInputs(control) {
  const config = await readRegular(path.join(control, '.aiwg/aiwg.config'));
  const models = await readRegular(path.join(control, 'models.json'));
  if (!config || !models) throw new Error('control workspace needs aiwg.config and models.json worker policy');
  const parsed = JSON.parse(config);
  JSON.parse(models);
  if (parsed.parallelism?.worker_dispatch !== true) throw new Error('control workspace worker dispatch is disabled');
  return { config: parsed, models, fingerprint: digest(JSON.stringify([config, models])) };
}

export async function projectionPlan({ tree, gitDir, source, git }) {
  if (process.env.AIWG_ARTIFACTS_PATH || await readRegular(path.join(tree, '.aiwg-location')) !== null) {
    throw new Error('shared artifact root: unset AIWG_ARTIFACTS_PATH and use a base without .aiwg-location');
  }
  const id = digest(tree);
  const baseConfig = await readRegular(path.join(tree, '.aiwg/aiwg.config'));
  const config = baseConfig === null ? { version: '1' } : JSON.parse(baseConfig);
  config.parallelism = source.config.parallelism;
  const provider = source.config.effects?.keyProvider ?? {};
  config.effects = { ...source.config.effects, project: `worker-tree-${id.slice(0, 24)}`,
    keyProvider: { type: provider.type ?? 'credential-store', account: `worker-tree/${id}`,
      ...(provider.service ? { service: provider.service } : {}),
      ...(provider.type === 'file' ? { path: path.join(gitDir, 'aiwg-worker-key') } : {}) } };
  const outputs = { '.aiwg/aiwg.config': `${JSON.stringify(config, null, 2)}\n`, 'models.json': source.models };
  const files = [];
  for (const [relative, content] of Object.entries(outputs)) {
    const before = await readRegular(path.join(tree, relative));
    const tracked = !!git(tree, ['ls-files', '--', relative]);
    files.push({ relative, content, before: before === null ? null : digest(before), digest: digest(content), tracked });
  }
  return files;
}

// updateInstalled() in src/config/aiwg-config.ts refreshes these two leaves
// during launch context deployment. Never exempt a whole installation record,
// new/deleted fields, or non-string replacements (including object subtrees).
const installationStampPaths = [['installed', '*', 'version'], ['installed', '*', 'installedAt']];
const pointer = parts => `#${parts.map(part => `/${part.replace(/~/g, '~0').replace(/\//g, '~1')}`).join('')}`;
function jsonDrift(before, after, allowStamps, parts = []) {
  if (before === after) return [];
  if (allowStamps && typeof before === 'string' && before && typeof after === 'string' && after
    && installationStampPaths.some(pattern => pattern.length === parts.length
      && pattern.every((part, index) => part === '*' || part === parts[index]))) return [];
  if (before !== null && after !== null && typeof before === 'object' && typeof after === 'object'
    && Array.isArray(before) === Array.isArray(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
      .flatMap(key => jsonDrift(Object.hasOwn(before, key) ? before[key] : undefined,
        Object.hasOwn(after, key) ? after[key] : undefined, allowStamps, [...parts, key]));
  }
  return [pointer(parts)];
}

export async function checkProjection(tree, files, allowBaseline = false) {
  for (const file of files) {
    const content = await readRegular(path.join(tree, file.relative));
    const actual = content === null ? null : digest(content);
    if (actual === file.digest || allowBaseline && actual === file.before) continue;
    let paths;
    try {
      // models.json has no launch installation stamps: retain its byte-exact
      // protection, while reporting structural paths for actionable refusals.
      paths = jsonDrift(JSON.parse(file.content), JSON.parse(content), file.relative === '.aiwg/aiwg.config');
      if (!paths.length && file.relative === '.aiwg/aiwg.config' && content !== null) continue;
    } catch { paths = []; } // Malformed JSON: name the root, never parser text/values.
    if (!paths.length) paths = ['#'];
    throw new Error(`target drift: ${paths.map(p => `${file.relative}${p}`).join(', ')}; retained operator content`);
  }
}

export async function applyProjection(tree, files, git) {
  await checkProjection(tree, files, true);
  // Hide tracked inputs BEFORE changing them; excludes cover untracked inputs.
  for (const file of files.filter(f => f.tracked)) git(tree, ['update-index', '--skip-worktree', '--', file.relative]);
  for (const file of files) {
    const filename = path.join(tree, file.relative);
    const before = await readRegular(filename);
    if (before !== null && digest(before) === file.digest) continue;
    await mkdir(path.dirname(filename), { recursive: true });
    const handle = await open(filename, constants.O_WRONLY | constants.O_NOFOLLOW
      | (before === null ? constants.O_CREAT | constants.O_EXCL : 0), 0o600);
    try {
      await handle.writeFile(file.content);
      await handle.truncate(Buffer.byteLength(file.content));
    } finally { await handle.close(); }
  }
}

export async function ensureExcludes(tree, git) {
  const filename = path.resolve(tree, git(tree, ['rev-parse', '--git-path', 'info/exclude']));
  const existing = await readRegular(filename) ?? '';
  const lines = new Set(existing.split(/\r?\n/));
  const missing = runtimeExcludes.filter(line => !lines.has(line));
  if (missing.length) await writeFile(filename, `${existing}${existing.endsWith('\n') || !existing ? '' : '\n'}${missing.join('\n')}\n`, { mode: 0o600 });
}
