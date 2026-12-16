// Prepare and remove direct-dispatch worktrees using existing Git, key and doctor owners.
import { execFileSync, execFile } from 'node:child_process';
import { mkdir, realpath, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { importImpl } from '../../_resolve-impl.mjs';
import { resolveBaseDigest } from './worktree-preparation.mjs';
import { applyProjection, checkProjection, digest, ensureExcludes, projectionPlan, readRegular, runtimeExcludes, sourceInputs, validateReceipt } from './worker-tree-projection.mjs';

const exec = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
export function treeGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
async function cli(cwd, args) {
  try {
    const { stdout } = await exec(process.execPath, [path.join(packageRoot, 'bin/aiwg.mjs'), ...args],
      { cwd, env: process.env, timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (error) {
    let reason;
    try { const report = JSON.parse(error.stdout); reason = JSON.stringify(report.qualification ?? report); }
    catch { reason = String(error.stderr || error.message).trim(); }
    throw new Error(`${args[0]} blocked: ${reason}`);
  }
}
async function repositoryLock(common) {
  const { acquireOwnerLock, reclaimOwnerLock, OwnerLockContentionError } = await importImpl(import.meta.url, 'utils/owner-lock.mjs');
  const filename = path.join(common, 'aiwg-worker-tree.lock');
  const deadline = Date.now() + 120_000;
  while (true) {
    try { return await acquireOwnerLock(filename); }
    catch (error) {
      if (!(error instanceof OwnerLockContentionError)) throw error;
      try { return await reclaimOwnerLock(filename, false); }
      catch (recovery) {
        if (!(recovery instanceof OwnerLockContentionError) && !recovery.message.startsWith('No interrupted apply;')) throw recovery;
      }
      if (Date.now() >= deadline) throw new Error('worktree preparation lock timed out; retry after the current preparation finishes');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}
async function registeredTrees(repo) {
  return treeGit(repo, ['worktree', 'list', '--porcelain', '-z']).split('\0')
    .filter(line => line.startsWith('worktree ')).map(line => line.slice(9));
}
async function canonical(filename) {
  const { canonicalFuturePath } = await importImpl(import.meta.url, 'models/worker-installation-store.mjs');
  return canonicalFuturePath(filename);
}
const receiptName = 'aiwg-worker-tree.json';
async function saveReceipt(filename, receipt) {
  await writeFile(filename, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
}

async function qualificationSnapshot(tree) {
  const { effectSession, openLedger } = await importImpl(import.meta.url, 'effects/host.js');
  const { readLedgerKeyring } = await importImpl(import.meta.url, 'effects/ledger.js');
  const keyring = await readLedgerKeyring(openLedger(await effectSession(tree)));
  const { withWorkerInstallationStore } = await importImpl(import.meta.url, 'models/worker-installation-store.mjs');
  return withWorkerInstallationStore([tree], async ({ stored }) => {
    const records = stored.registrations.filter(row => row.installation?.cwd === tree).sort((a, b) => a.cli.localeCompare(b.cli));
    if (!keyring || !records.length) throw new Error('qualification drift: keyring or workspace approval missing');
    return digest(JSON.stringify([keyring, records]));
  });
}

async function signingReady(tree) {
  const { effectSession, openLedger, keyProvider } = await importImpl(import.meta.url, 'effects/host.js');
  const { readLedgerKeyring } = await importImpl(import.meta.url, 'effects/ledger.js');
  const session = await effectSession(tree);
  const { selectedProvider } = await importImpl(import.meta.url, 'effects/host-registry/selection.js');
  // Production preflight refuses an unregistered or uninitialized tree with its
  // reviewed adopt/init command, before the legacy provisioning call can run.
  await selectedProvider(session, true);
  return !!await readLedgerKeyring(openLedger(session));
}

export async function prepareDispatchTree({ target, branch, base, repo = process.cwd(), from = process.cwd() }, runCli = cli) {
  const control = await realpath(from);
  repo = await realpath(treeGit(repo, ['rev-parse', '--show-toplevel']));
  const tree = await canonical(path.resolve(target));
  const common = await realpath(path.resolve(repo, treeGit(repo, ['rev-parse', '--git-common-dir'])));
  const lease = await repositoryLock(common);
  let created = false;
  let managed = false;
  let baseDigest;
  try {
    const source = await sourceInputs(control);
    try { baseDigest = resolveBaseDigest({ repoRoot: repo, revision: base }); }
    catch { throw new Error(`base ${JSON.stringify(base)} does not resolve to a commit in source repository ${JSON.stringify(repo)}`); }
    const registered = (await registeredTrees(repo)).includes(tree);
    if (!registered) {
      // A pre-existing directory belongs to the operator, including an empty one.
      const { lstat } = await import('node:fs/promises');
      try { await lstat(tree); throw new Error('unmanaged existing worktree path; retained operator content'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      treeGit(repo, ['check-ref-format', '--branch', branch]);
      const ref = `refs/heads/${branch}`;
      if (treeGit(repo, ['for-each-ref', '--format=%(refname)', ref]).split('\n').includes(ref)) throw new Error('branch already exists; retained existing branch');
      await mkdir(path.dirname(tree), { recursive: true, mode: 0o700 });
      await mkdir(tree, { mode: 0o700 });
      // -b refuses an existing branch; never adopt or reset an unrelated branch.
      try { treeGit(repo, ['worktree', 'add', '-b', branch, tree, baseDigest]); }
      catch (error) {
        // Git can create the branch before another Git lock prevents tree creation.
        if (!(await registeredTrees(repo)).includes(tree)) {
          treeGit(repo, ['update-ref', '-d', ref, baseDigest]);
          await rmdir(tree).catch(() => {}); // Never recursively remove unexpected content.
        }
        throw error;
      }
      created = true;
    }
    const gitDir = await realpath(path.resolve(tree, treeGit(tree, ['rev-parse', '--git-dir'])));
    const filename = path.join(gitDir, receiptName);
    const stored = await readRegular(filename);
    let receipt = stored === null ? null : JSON.parse(stored);
    if (receipt) validateReceipt(receipt);
    if (registered && !receipt) throw new Error('unmanaged registered worktree; no preparation receipt');
    if (receipt && (receipt.tree !== tree || receipt.control !== control || (receipt.repo ?? receipt.control) !== repo || receipt.branch !== branch || receipt.base !== baseDigest)) {
      throw new Error('preparation identity drift: path, branch, control, repository or base changed');
    }
    if (treeGit(tree, ['symbolic-ref', '--short', 'HEAD']) !== branch
      || treeGit(tree, ['rev-parse', 'HEAD']) !== baseDigest) throw new Error('branch or HEAD drift; retained worktree');
    if (receipt && receipt.source !== source.fingerprint) throw new Error('source drift: control config or models.json changed; retained projection');
    if (!receipt) {
      receipt = { version: 1, tree, control, repo, branch, base: baseDigest, source: source.fingerprint, ready: false,
        files: await projectionPlan({ tree, gitDir, source, git: treeGit }) };
      await saveReceipt(filename, receipt);
    }
    managed = true;
    await checkProjection(tree, receipt.files, !receipt.ready);
    if (receipt.ready) {
      await signingReady(tree);
      if (await qualificationSnapshot(tree) !== receipt.qualification) throw new Error('qualification drift: signing trust or approvals changed');
      const excluded = await readRegular(path.resolve(tree, treeGit(tree, ['rev-parse', '--git-path', 'info/exclude']))) ?? '';
      if (runtimeExcludes.some(line => !excluded.split(/\r?\n/).includes(line))) throw new Error('exclude drift; retained worktree');
      for (const file of receipt.files.filter(f => f.tracked)) {
        if (!treeGit(tree, ['ls-files', '-v', '--', file.relative]).startsWith('S ')) throw new Error(`index drift: ${file.relative}`);
      }
      return { tree, repo, base: baseDigest, unchanged: true };
    }
    await ensureExcludes(tree, treeGit);
    await applyProjection(tree, receipt.files, treeGit);
    if (!await signingReady(tree)) await runCli(tree, ['effect', 'keys', 'init', '--json']);
    const report = await runCli(tree, ['doctor', '--probe-workers', '--qualify', '--yes', '--json']);
    if (report.qualification?.status !== 'recorded') throw new Error(`qualification blocked: ${JSON.stringify(report.qualification)}`);
    receipt.ready = true;
    receipt.qualification = await qualificationSnapshot(tree);
    await saveReceipt(filename, receipt);
    return { tree, repo, base: baseDigest, unchanged: false };
  } catch (error) {
    if (created && !managed) {
      try {
        treeGit(repo, ['worktree', 'remove', tree]);
        treeGit(repo, ['update-ref', '-d', `refs/heads/${branch}`, baseDigest]);
      } catch { /* Preserve unexpected changes rather than force-remove them. */ }
    }
    throw error;
  } finally { await lease.release(); }
}

export async function removeDispatchTree({ target, repo: requestedRepo, from = process.cwd() }) {
  const control = await realpath(from);
  const tree = await canonical(path.resolve(target));
  const { lstat } = await import('node:fs/promises');
  try { await lstat(tree); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { tree, unchanged: true };
  }
  let gitDir;
  try { gitDir = path.resolve(tree, treeGit(tree, ['rev-parse', '--git-dir'])); }
  catch { throw new Error('unmanaged existing path; retained operator content'); }
  const filename = path.join(gitDir, receiptName);
  const raw = await readRegular(filename);
  if (!raw) throw new Error('unmanaged registered worktree; no preparation receipt');
  const receipt = JSON.parse(raw);
  validateReceipt(receipt);
  const repo = receipt.repo ?? receipt.control; // pre-#4637 receipts: control repository
  if (receipt.tree !== tree || receipt.control !== control
    || requestedRepo !== undefined && await realpath(treeGit(requestedRepo, ['rev-parse', '--show-toplevel'])) !== repo) {
    throw new Error('preparation identity drift');
  }
  const common = await realpath(path.resolve(repo, treeGit(repo, ['rev-parse', '--git-common-dir'])));
  const lease = await repositoryLock(common);
  try {
    if (!(await registeredTrees(repo)).includes(tree)) throw new Error('preparation identity drift: tree is not registered in recorded source repository');
    if (await readRegular(filename) !== raw) throw new Error('preparation receipt drift; retained worktree');
    await checkProjection(tree, receipt.files);
    if (treeGit(tree, ['status', '--porcelain', '--untracked-files=all'])) throw new Error('dirty worktree; retained operator work');
    // Capture the configured store while its config still exists; no key values are read.
    const { effectSession, keyStore } = await importImpl(import.meta.url, 'effects/host.js');
    const session = await effectSession(tree);
    let stores = [];
    if (session.deps.keyStore) stores = ['current', 'next'].map(role => keyStore(session, role)).filter(Boolean);
    else {
      const { readPublicHostContext } = await importImpl(import.meta.url, 'security/trust-host-read.mjs');
      let context;
      try { context = readPublicHostContext(tree); }
      catch (error) { if (error.code !== 'HOST_PROJECT_RETIRED') throw error; }
      if (context) {
        const argv = ['aiwg', 'effect', 'keys', 'unenroll', '--workspace', tree, '--expected-registry-digest', context.digest,
          '--reason', 'remove the prepared worktree', context.project.adminPolicy === 'grant-required' ? '--dry-run' : '--interactive'];
        throw new Error(`HOST_PROJECT_UNENROLL_REQUIRED: ${argv.map(word => `'${word.replaceAll("'", "'\\''")}'`).join(' ')}; then retry removal. Registered key material is retained.`);
      }
    }
    const { listWorkerApprovals, forgetWorkerApproval } = await importImpl(import.meta.url, 'models/worker-installation-store.mjs');
    if ((await listWorkerApprovals({ cwd: control })).some(row => row.workspace === tree)) {
      await forgetWorkerApproval({ cwd: control, workspace: tree, yes: true });
    }
    for (const store of stores) await store.deleteSecret();
    treeGit(repo, ['worktree', 'remove', tree]);
    return { tree, unchanged: false };
  } finally { await lease.release(); }
}
