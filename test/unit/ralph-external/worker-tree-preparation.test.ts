// Exercise resumable preparation and preservation boundaries without model calls.
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareDispatchTree, removeDispatchTree, treeGit } from '../../../tools/ralph-external/lib/worker-tree-dispatch.mjs';
import { checkProjection, digest, readRegular, runtimeExcludes, sourceInputs, validateReceipt } from '../../../tools/ralph-external/lib/worker-tree-projection.mjs';
import { effectSession, keyStore, openLedger, keyProvider } from '../../../src/effects/host.js';
import * as effectHost from '../../../src/effects/host.js';
import { generateLedgerKeySecret } from '../../../src/effects/keys.js';
import { initLedgerKeyring } from '../../../src/effects/ledger.js';
import { withWorkerInstallationStore, writeWorkerInstallationStore } from '../../../src/models/worker-installation-store.mjs';
import { registerSourceSession, unenrollSourceFixture } from '../../helpers/registered-source-signing.js';
import { provisionWorkerFixtureKey } from '../../helpers/worker-fixture-key.mjs';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';

const roots: string[] = [];
const restores: Array<() => void> = [];
const sourceSession = effectHost.effectSession;
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const restore of restores.splice(0).reverse()) restore();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture({ trackedModels = false, pointer = false, credential = false, authority = true } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'aiwg-tree-unit-'));
  roots.push(root);
  restores.push(installHostRegistryUnitAccount(root, undefined, { allowTmpfs: true }));
  const from = path.join(root, 'control');
  await mkdir(path.join(from, '.aiwg'), { recursive: true });
  const originalSession = sourceSession;
  if (authority) vi.spyOn(effectHost, 'effectSession').mockImplementation(async (cwd, subsystem, deps = {}) => {
    if (cwd === from || !cwd.startsWith(root + path.sep)) return originalSession(cwd, subsystem, deps);
    const file = await provisionWorkerFixtureKey(root, cwd);
    return registerSourceSession(await originalSession(cwd, subsystem, deps), file, false);
  });
  vi.stubEnv('AIWG_CONFIG', path.join(root, '.config/aiwg'));
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  vi.stubEnv('AIWG_ARTIFACTS_PATH', '');
  const git = (args: string[], cwd = from, input?: string) => execFileSync('git', args,
    { cwd, input, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' }).trim();
  git(['init', '-q']);
  await writeFile(path.join(from, '.aiwg/aiwg.config'), '{"version":"1","unrelated":"retained"}');
  await writeFile(path.join(from, 'README.md'), 'base\n');
  if (trackedModels) await writeFile(path.join(from, 'models.json'), '{}');
  if (pointer) await writeFile(path.join(from, '.aiwg-location'), path.join(root, 'external'));
  git(['add', '-A']);
  const tree = git(['write-tree']);
  const base = git(['-c', 'user.name=Synthetic', '-c', 'user.email=worker@example.test',
    'commit-tree', tree], from, 'base\n');
  git(['update-ref', 'refs/heads/main', base]);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const configFile = path.join(from, '.aiwg/aiwg.config');
  const config = { version: '1', effects: { keyProvider: credential ? { service: 'synthetic-service', account: 'synthetic-control-account' }
    : { type: 'file', path: path.join(root, 'never-read-control-key') } },
  parallelism: { worker_dispatch: true, clis: {}, groups: {} } };
  await writeFile(configFile, JSON.stringify(config));
  await writeFile(path.join(from, 'models.json'), '{"defaults":{}}');
  const target = path.join(root, 'writer');
  const options = { target, from, repo: from, base, branch: 'writer' };
  const run = vi.fn(async (cwd: string, args: string[]) => {
    if (args[0] === 'effect') {
      const session = await effectSession(cwd);
      await registerSourceSession(session, await provisionWorkerFixtureKey(root, cwd));
      await initLedgerKeyring(openLedger(session));
      return {};
    }
    await withWorkerInstallationStore([from], async ({ filename, stored }: any) => {
      stored.registrations.push({ cli: 'synthetic', installation: { cwd } });
      await writeWorkerInstallationStore(filename, stored, [from]);
    });
    return { qualification: { status: 'recorded' } };
  });
  const prepare = () => prepareDispatchTree(options, run);
  const gitDir = () => path.resolve(target, git(['rev-parse', '--git-dir'], target));
  return { root, from, target, options, config, configFile, git, gitDir, run, prepare };
}

describe('T-OG-04 resumable dispatch tree preparation', () => {
  it('E9 unsigned projection refuses production signing before fixture authority is injected', async () => {
    const f = await fixture({ authority: false });
    await expect(f.prepare()).rejects.toThrow('adopt');
    expect(f.run).not.toHaveBeenCalled();
    const config = JSON.parse(await readFile(path.join(f.target, '.aiwg/aiwg.config'), 'utf8'));
    expect(config.effects).not.toHaveProperty('keyProvider');
    expect(config.effects).not.toHaveProperty('approvalSigner');
    await expect(keyProvider(await effectSession(f.target)).load()).rejects.toThrow('adopt');
    await expect(readFile(path.join(f.root, 'never-read-control-key'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('E9 registered removal requires gated unenrollment and preserves the host tombstone', async () => {
    const f = await fixture({ authority: false });
    await expect(f.prepare()).rejects.toThrow('adopt');
    const { directoryIdentity } = await import('../../../src/effects/host-registry/identity.mjs');
    const { emptyRegistry } = await import('../../../src/effects/host-registry/operation.js');
    const { readRegistry } = await import('../../../src/effects/host-registry/store.mjs');
    const { registryKeysCommand } = await import('../../../src/cli/handlers/effect-registry.js');
    const config = JSON.parse(await readFile(path.join(f.target, '.aiwg/aiwg.config'), 'utf8'));
    const registry = emptyRegistry(); registry.revision = 1;
    registry.projects.push({ id: 'registered-tree', workspace: directoryIdentity(f.target), gitDir: directoryIdentity(f.gitDir()),
      artifactRoot: directoryIdentity(path.join(f.target, '.aiwg')), tenant: 'local', project: config.effects.project,
      routine: {}, approvals: [], retiredApprovals: [], acceptedRoot: null, acceptedStateDigest: null,
      approvalPolicy: 'legacy-bound', adminPolicy: 'terminal-or-grant', ceilingPreimages: [], formatFloors: [], archivedTrust: [],
      dormantSubsystems: ['review', 'job', 'delivery', 'custom'] });
    const security = path.join(f.root, '.config/aiwg/security'); await mkdir(security, { recursive: true, mode: 0o700 });
    await writeFile(path.join(security, 'key-registry.json'), JSON.stringify(registry), { mode: 0o600 });
    await expect(removeDispatchTree(f.options)).rejects.toThrow('HOST_PROJECT_UNENROLL_REQUIRED');
    expect(await readFile(path.join(f.target, 'README.md'), 'utf8')).toBe('base\n');
    const view = await readRegistry();
    const result = await registryKeysCommand({ cwd: f.target, args: ['keys', 'unenroll', '--workspace', f.target,
      '--expected-registry-digest', view.digest, '--reason', 'remove synthetic tree', '--interactive', '--format', 'json'] } as any,
      {}, { confirm: async () => {} });
    expect(result?.exitCode, result?.message).toBe(0);
    await removeDispatchTree(f.options);
    expect((await readRegistry()).registry.tombstones.some(t => t.kind === 'project' && t.id === 'registered-tree')).toBe(true);
    await expect(readFile(path.join(f.target, 'README.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('protects tracked policies as well as untracked ones and reruns without mutations', async () => {
    const f = await fixture({ trackedModels: true });
    await f.prepare();
    expect(JSON.parse(await readFile(path.join(f.target, '.aiwg/aiwg.config'), 'utf8')).unrelated).toBe('retained');
    expect(f.git(['ls-files', '-v', 'models.json'], f.target)).toMatch(/^S /);
    f.git(['add', '-A'], f.target);
    expect(f.git(['diff', '--cached', '--name-only'], f.target)).toBe('');
    expect(await f.prepare()).toEqual({ tree: f.target, repo: f.from, base: f.options.base, unchanged: true });
    expect(f.run).toHaveBeenCalledTimes(2);
    await expect(removeDispatchTree(f.options)).rejects.toThrow('HOST_PROJECT_UNENROLL_REQUIRED');
    await unenrollSourceFixture(f.target);
    await removeDispatchTree(f.options);
    expect(await removeDispatchTree(f.options)).toEqual({ tree: f.target, unchanged: true });
  });

  it('requires a protected unenrollment preview and propagates pending host authority without removing the tree', async () => {
    const f = await fixture({ authority: false });
    await expect(f.prepare()).rejects.toThrow('adopt');
    const { directoryIdentity } = await import('../../../src/effects/host-registry/identity.mjs');
    const { emptyRegistry } = await import('../../../src/effects/host-registry/operation.js');
    const { accountPaths } = await import('../../../src/effects/host-registry/files.mjs');
    const configPath = path.join(f.target, '.aiwg/aiwg.config'), configBytes = await readFile(configPath);
    const registry = emptyRegistry(); registry.revision = 1;
    registry.projects.push({ id: 'protected-tree', workspace: directoryIdentity(f.target), gitDir: directoryIdentity(f.gitDir()),
      artifactRoot: directoryIdentity(path.join(f.target, '.aiwg')), tenant: 'local', project: JSON.parse(configBytes.toString()).effects.project,
      routine: {}, approvals: [], retiredApprovals: [], acceptedRoot: null, acceptedStateDigest: null,
      approvalPolicy: 'legacy-bound', adminPolicy: 'grant-required', ceilingPreimages: [], formatFloors: [], archivedTrust: [],
      dormantSubsystems: ['review', 'job', 'delivery', 'custom'] });
    const paths = accountPaths(); await mkdir(paths.security, { recursive: true, mode: 0o700 });
    const bytes = JSON.stringify(registry); await writeFile(paths.registry, bytes, { mode: 0o600 });
    await expect(removeDispatchTree(f.options)).rejects.toThrow(/HOST_PROJECT_UNENROLL_REQUIRED:.*'--dry-run'/);
    // An in-progress host transaction is not the retired-project exception: preserve and propagate it.
    await writeFile(paths.lock, 'pending synthetic transaction', { mode: 0o600 });
    await expect(removeDispatchTree(f.options)).rejects.toMatchObject({ code: 'HOST_TRANSACTION_PENDING' });
    expect(await readFile(paths.registry, 'utf8')).toBe(bytes);
    expect(await readFile(paths.lock, 'utf8')).toBe('pending synthetic transaction');
    expect(await readFile(configPath)).toEqual(configBytes);
    expect(await readFile(path.join(f.target, 'README.md'), 'utf8')).toBe('base\n');
    expect(f.git(['worktree', 'list', '--porcelain'])).toContain(f.target);
    await expect(readFile(path.join(f.root, 'never-read-control-key'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('serializes in-process contenders and recovers a proven dead lock owner', async () => {
    const f = await fixture();
    const filename = path.join(f.from, '.git/aiwg-worker-tree.lock');
    const owner = pathToFileURL(path.resolve('src/utils/owner-lock.mjs')).href;
    execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { acquireOwnerLock } from ${JSON.stringify(owner)}; await acquireOwnerLock(${JSON.stringify(filename)});`],
    { timeout: 30_000, killSignal: 'SIGKILL' });
    const results = await Promise.all([f.prepare(), prepareDispatchTree({ ...f.options,
      target: path.join(f.root, 'second'), branch: 'second' }, f.run)]);
    expect(results.every((result: any) => !result.unchanged)).toBe(true);
    expect(f.run).toHaveBeenCalledTimes(4);
  });

  it('resolves and locks the member repository independently of control policy (#4637)', async () => {
    const f = await fixture();
    const member = path.join(f.from, 'repos/member');
    await mkdir(path.join(member, 'subdir'), { recursive: true });
    f.git(['init', '-q'], member);
    await writeFile(path.join(member, 'member.txt'), 'member history');
    f.git(['add', 'member.txt'], member);
    const base = f.git(['-c', 'user.name=Synthetic', '-c', 'user.email=worker@example.test',
      'commit-tree', f.git(['write-tree'], member)], member, 'member base\n');
    f.git(['update-ref', 'refs/heads/main', base], member);
    f.git(['symbolic-ref', 'HEAD', 'refs/heads/main'], member);
    await expect(prepareDispatchTree({ ...f.options, repo: member }, f.run))
      .rejects.toThrow(`does not resolve to a commit in source repository ${JSON.stringify(member)}`);
    const original = f.run.getMockImplementation()!;
    f.run.mockImplementation(async (cwd, args) => {
      expect(await readFile(path.join(member, '.git/aiwg-worker-tree.lock/owner.json'), 'utf8')).toContain('generation');
      await expect(readFile(path.join(f.from, '.git/aiwg-worker-tree.lock/owner.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      return original(cwd, args);
    });
    const previous = process.cwd();
    try {
      process.chdir(path.join(member, 'subdir'));
      expect(await prepareDispatchTree({ target: f.target, from: f.from, branch: 'writer', base: 'HEAD' }, f.run))
        .toMatchObject({ repo: member, base, unchanged: false });
    } finally { process.chdir(previous); }
    await expect(removeDispatchTree(f.options)).rejects.toThrow('identity drift');
    await unenrollSourceFixture(f.target);
    await removeDispatchTree({ target: f.target, from: f.from });
    expect(f.git(['worktree', 'list', '--porcelain'], member)).not.toContain(f.target);
  });

  it('cleans a branch created before Git fails worktree creation, then permits retry', async () => {
    const f = await fixture();
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).trim();
    const bin = path.join(f.root, 'bin');
    await mkdir(bin);
    await writeFile(path.join(bin, 'git'), `#!${process.execPath}
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args[0] === 'worktree' && args[1] === 'add') {
  const branch = args[args.indexOf('-b') + 1];
  const result = spawnSync(${JSON.stringify(realGit)}, ['branch', branch, args.at(-1)], { stdio: 'inherit', timeout: 30000, killSignal: 'SIGKILL' });
  if (result.status !== 0) process.exit(result.status ?? 1);
  process.stderr.write('synthetic Git lock contention after branch creation');
  process.exit(128);
}
const result = spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit', timeout: 30000, killSignal: 'SIGKILL' });
process.exit(result.status ?? 1);
`, { mode: 0o755 });
    const previousPath = process.env.PATH!;
    vi.stubEnv('PATH', `${bin}${path.delimiter}${previousPath}`);
    await expect(f.prepare()).rejects.toThrow('synthetic Git lock contention');
    expect(f.git(['for-each-ref', '--format=%(refname)', 'refs/heads/writer'])).toBe('');
    expect(await readRegular(path.join(f.target, 'models.json'))).toBeNull();
    vi.stubEnv('PATH', previousPath);
    expect(await f.prepare()).toMatchObject({ unchanged: false });
  });

  it('resumes an interrupted qualification and never replaces a later personal edit', async () => {
    const f = await fixture();
    f.run.mockRejectedValueOnce(new Error('synthetic init failure'));
    await expect(f.prepare()).rejects.toThrow('synthetic init failure');
    expect(await f.prepare()).toMatchObject({ unchanged: false });
    await writeFile(path.join(f.target, 'models.json'), 'personal');
    await expect(f.prepare()).rejects.toThrow('target drift');
    await expect(removeDispatchTree(f.options)).rejects.toThrow('target drift');
    expect(await readFile(path.join(f.target, 'models.json'), 'utf8')).toBe('personal');
  });

  it('retains a partially qualified tree and retries existing projections', async () => {
    const f = await fixture();
    const original = f.run.getMockImplementation()!;
    f.run.mockImplementation(async (cwd, args) => args[0] === 'doctor'
      ? { qualification: { status: 'partial' } } : original(cwd, args));
    await expect(f.prepare()).rejects.toThrow('qualification blocked');
    f.run.mockImplementation(original);
    expect(await f.prepare()).toMatchObject({ unchanged: false });
  });

  it.each(['source', 'identity', 'HEAD', 'index', 'exclude', 'approval', 'approval-content', 'keyring'])('reports %s drift', async kind => {
    const f = await fixture();
    await f.prepare();
    if (kind === 'source') await writeFile(path.join(f.from, 'models.json'), '{}');
    if (kind === 'identity') f.options.branch = 'different';
    if (kind === 'HEAD') f.git(['symbolic-ref', 'HEAD', 'refs/heads/main'], f.target);
    if (kind === 'index') f.git(['update-index', '--no-skip-worktree', '.aiwg/aiwg.config'], f.target);
    if (kind === 'exclude') await writeFile(path.resolve(f.target, f.git(['rev-parse', '--git-path', 'info/exclude'], f.target)), '');
    if (kind === 'approval') await writeFile(path.join(f.root, '.config/aiwg/worker-installations.json'), '{"version":1,"registrations":[]}');
    if (kind === 'approval-content') {
      const filename = path.join(f.root, '.config/aiwg/worker-installations.json');
      const stored = JSON.parse(await readFile(filename, 'utf8'));
      stored.registrations[0].changed = true;
      await writeFile(filename, JSON.stringify(stored));
    }
    if (kind === 'keyring') {
      const ledger = openLedger(await effectSession(f.target));
      await unlink(ledger.paths().keyring);
    }
    await expect(f.prepare()).rejects.toThrow(/drift/);
  });

  it('does not adopt unmanaged directories or registered worktrees', async () => {
    const f = await fixture();
    await mkdir(f.target);
    await writeFile(path.join(f.target, 'personal'), 'keep');
    await expect(f.prepare()).rejects.toThrow('unmanaged');
    await expect(removeDispatchTree(f.options)).rejects.toThrow('unmanaged');
    await rm(f.target, { recursive: true });
    f.git(['worktree', 'add', '-b', 'writer', f.target, f.options.base]);
    await expect(f.prepare()).rejects.toThrow('no preparation receipt');
    await expect(removeDispatchTree(f.options)).rejects.toThrow('no preparation receipt');
  });

  it('retains dirty and untracked work during removal', async () => {
    const f = await fixture();
    await f.prepare();
    await writeFile(path.join(f.target, 'personal'), 'keep');
    await expect(removeDispatchTree(f.options)).rejects.toThrow('dirty');
    expect(await readFile(path.join(f.target, 'personal'), 'utf8')).toBe('keep');
    await unlink(path.join(f.target, 'personal'));
    const receiptPath = path.join(f.gitDir(), 'aiwg-worker-tree.json');
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    receipt.control = '/not-the-control';
    await writeFile(receiptPath, JSON.stringify(receipt));
    await expect(removeDispatchTree(f.options)).rejects.toThrow('identity drift');
  });

  it.each(['pointer', 'override', 'branch'])('refuses unsafe %s preparation without leaving empty branches', async kind => {
    const f = await fixture({ pointer: kind === 'pointer' });
    if (kind === 'override') vi.stubEnv('AIWG_ARTIFACTS_PATH', path.join(f.root, 'shared'));
    if (kind === 'branch') f.git(['branch', 'writer', f.options.base]);
    await expect(f.prepare()).rejects.toThrow(kind === 'branch' ? /branch already/ : /shared artifact root/);
    if (kind !== 'branch') expect(f.git(['for-each-ref', '--format=%(refname)', 'refs/heads/writer'])).toBe('');
  });

  it('E9 unsigned projection omits credential-store coordinates', async () => {
    const f = await fixture({ credential: true });
    f.run.mockRejectedValueOnce(new Error('synthetic store unavailable'));
    await expect(f.prepare()).rejects.toThrow('synthetic store unavailable');
    const config = JSON.parse(await readFile(path.join(f.target, '.aiwg/aiwg.config'), 'utf8'));
    expect(config.effects).not.toHaveProperty('keyProvider');
    expect(config.effects).not.toHaveProperty('approvalSigner');
  });

  it('propagates a real offline doctor refusal and retains a resumable tree', async () => {
    const doctor = await doctorWorkerCliFixture(true); roots.push(doctor.root);
    await chmod(path.join(doctor.installed, 'package.json'), 0o664);
    const f = await fixture();
    await expect(prepareDispatchTree(f.options, async (cwd, args) => {
      if (args[0] === 'effect') return f.run(cwd, args);
      const result = await doctor.run(args);
      expect(result.code).not.toBe(0);
      return JSON.parse(result.stdout);
    })).rejects.toThrow(/qualification blocked/);
    expect(await readRegular(path.join(f.gitDir(), 'aiwg-worker-tree.json'))).toContain('"ready": false');
  });

  it('refuses symlinked and malformed projection inputs', async () => {
    const f = await fixture();
    expect(await readRegular(path.join(f.root, 'absent'))).toBeNull();
    await expect(readRegular(f.from)).rejects.toThrow('file drift');
    await symlink(f.configFile, path.join(f.root, 'link'));
    await expect(readRegular(path.join(f.root, 'link'))).rejects.toThrow('symlink');
    await writeFile(f.configFile, '{}');
    await expect(sourceInputs(f.from)).rejects.toThrow('disabled');
    await unlink(path.join(f.from, 'models.json'));
    await expect(sourceInputs(f.from)).rejects.toThrow('needs');
    await expect(checkProjection(f.from, [{ relative: 'absent', digest: digest('expected') }])).rejects.toThrow('target drift');
    expect(runtimeExcludes).toContain('/models.json');
    expect(treeGit(f.from, ['rev-parse', 'HEAD'])).toBe(f.options.base);
  });

  it('refuses receipt path tampering and inconsistent content before touching any files', async () => {
    const f = await fixture();
    await f.prepare();
    const filename = path.join(f.gitDir(), 'aiwg-worker-tree.json');
    const original = JSON.parse(await readFile(filename, 'utf8'));
    for (const alter of [
      (r: any) => { r.repo = 'relative'; }, (r: any) => { delete r.repo; r.control = 'relative'; }, (r: any) => { r.base = 'main'; },
      (r: any) => { r.version = 2; }, (r: any) => { r.ready = null; }, (r: any) => { r.files = null; },
      (r: any) => { r.files.pop(); }, (r: any) => { r.files[0].relative = '../outside'; },
      (r: any) => { r.files[0].content = 'different'; }, (r: any) => { r.files[0].before = 'invalid'; },
      (r: any) => { r.files[0].tracked = 'true'; },
    ]) {
      const receipt = structuredClone(original);
      alter(receipt);
      expect(() => validateReceipt(receipt)).toThrow('receipt drift');
    }
    // A receipt written before #4637 has no repo; its tree was created in the control repository.
    const { repo: _repo, ...legacy } = structuredClone(original);
    expect(() => validateReceipt(legacy)).not.toThrow();
    original.files[0].relative = '../outside';
    await writeFile(filename, JSON.stringify(original));
    await expect(f.prepare()).rejects.toThrow('receipt drift');
    await expect(removeDispatchTree(f.options)).rejects.toThrow('receipt drift');
  });
});
