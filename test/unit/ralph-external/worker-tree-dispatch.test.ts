// Offline worktree preparation through the shipped ralph-external owner (#4623).
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { installedFixtureUnenrollScript } from '../../helpers/installed-fixture-unenroll.js';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';
import { installedHostResourceReaders } from '../../helpers/host-resource-handler.js';
import { workerFixtureKeyPath } from '../../helpers/worker-fixture-key.mjs';

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const f = await doctorWorkerCliFixture(true);
  roots.push(f.root);
  await symlink(execFileSync('which', ['git'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).trim(), path.join(f.root, 'fake-bin/git'));
  const git = (args: string[], cwd = f.project, input?: string) => execFileSync('git', args,
    { cwd, input, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' }).trim();
  git(['init', '-q']);
  const configPath = path.join(f.project, '.aiwg/aiwg.config');
  const config = await readFile(configPath, 'utf8');
  await writeFile(configPath, JSON.stringify({ version: '1', providers: ['codex'], installed: {
    'aiwg-utils': { version: '2026.11.9', source: 'bundled', installedAt: '2026-11-25T20:15:10.529Z',
      deployedTo: { codex: { agents: 1, commands: 2, skills: 3, rules: 4 } } },
  } }));
  await writeFile(path.join(f.project, 'README.md'), 'Synthetic base\n');
  git(['add', '.aiwg/aiwg.config', 'README.md']);
  const tree = git(['write-tree']);
  const base = git(['-c', 'user.name=Synthetic', '-c', 'user.email=worker@example.test',
    'commit-tree', tree], f.project, 'Synthetic base\n');
  git(['update-ref', 'refs/heads/main', base]);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await writeFile(configPath, config);
  const healthFile = path.join(f.installed, 'tools/cli/doctor-worker-health.mjs');
  const health = await readFile(healthFile, 'utf8');
  await writeFile(healthFile, health.replace('hostResources: readLiveHostResources({ paths: [cwd]',
    `hostResources: readLiveHostResources({ ...${installedHostResourceReaders()}, paths: [cwd]`));
  const run = async (args: string[], cwd = f.project) => {
    try { return { code: 0, ...await exec(process.execPath,
      [path.join(f.installed, 'tools/ralph-external/index.mjs'), ...args],
      { cwd, env: f.env, timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 }) }; }
    catch (error: any) { return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }; }
  };
  const target = path.join(f.root, 'writer');
  const fixtureKeyPath = (tree: string) => workerFixtureKeyPath(path.join(f.root, 'signing-fixture-account'), tree);
  const prepare = (where = target, branch = 'writer') => run(['--prepare-worker-tree', where,
    '--branch', branch, '--base', base, '--from', f.project]);
  const resolve = async (where = target) => {
    await writeFile(path.join(where, 'brief.txt'), 'Synthetic brief.');
    try { return { code: 0, ...await exec(process.execPath, [path.join(f.root, 'models.mjs'), 'resolve',
      '--role', 'coding', '--task', 'implementation', '--group', 'workers', '--brief', path.join(where, 'brief.txt'),
      '--workdir', where, '--final-output', path.join(where, 'result.json'), '--format', 'json'],
    { cwd: where, env: f.env, timeout: 60_000, killSignal: 'SIGKILL' }) }; }
    catch (error: any) { return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }; }
  };
  const script = await installedFixtureUnenrollScript(f.root, f.installed);
  const unenroll = () => exec(process.execPath, [script, target], { cwd: f.project, env: f.env, timeout: 30000, killSignal: 'SIGKILL' });
  return { ...f, git, base, run, target, prepare, resolve, fixtureKeyPath, unenroll };
}

describe('T-OG-04 worker tree dispatch preparation (#4623)', () => {
  it('projects, isolates keys, qualifies and resolves without manual steps; rerun is read-only', async () => {
    const f = await fixture();
    const result = await f.prepare();
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(result.stdout.trim()).toMatch(/^ready /);
    const configFile = path.join(f.target, '.aiwg/aiwg.config');
    const config = JSON.parse(await readFile(configFile, 'utf8'));
    const control = JSON.parse(await readFile(path.join(f.project, '.aiwg/aiwg.config'), 'utf8'));
    expect(config.parallelism).toEqual(control.parallelism);
    expect(config.effects).not.toHaveProperty('keyProvider');
    expect(config.effects).not.toHaveProperty('approvalSigner');
    const resolved = await f.resolve();
    expect(resolved.code, resolved.stdout + resolved.stderr).toBe(0);
    expect(JSON.parse(resolved.stdout).status).toBe('eligible');
    await rm(path.join(f.target, 'brief.txt'));
    await mkdir(path.join(f.target, '.handoff'));
    await writeFile(path.join(f.target, '.handoff/runtime.json'), '{}');
    f.git(['add', '-A'], f.target);
    expect(f.git(['diff', '--cached', '--name-only'], f.target)).toBe('');
    expect(f.git(['ls-files', '-v', '.aiwg/aiwg.config'], f.target)).toMatch(/^S /);
    const before = await readFile(configFile, 'utf8');
    const again = await f.prepare();
    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect(again.stdout).toContain('unchanged');
    expect(await readFile(configFile, 'utf8')).toBe(before);
  }, 120_000);

  it.each([false, true])('uses the member history with explicit --repo=%s and control policy (#4637)', async explicit => {
    const f = await fixture();
    const member = path.join(f.project, 'repos/member');
    const nested = path.join(member, 'src');
    await mkdir(nested, { recursive: true });
    f.git(['init', '-q'], member);
    await writeFile(path.join(member, 'member.txt'), 'member history only\n');
    f.git(['add', 'member.txt'], member);
    const tree = f.git(['write-tree'], member);
    const base = f.git(['-c', 'user.name=Synthetic', '-c', 'user.email=worker@example.test',
      'commit-tree', tree], member, 'member base\n');
    f.git(['update-ref', 'refs/heads/main', base], member);
    f.git(['symbolic-ref', 'HEAD', 'refs/heads/main'], member);
    f.git(['update-ref', 'refs/remotes/origin/main', base], member);
    f.git(['update-ref', 'refs/heads/control-only', f.base]);
    const args = ['--prepare-worker-tree', f.target, '--branch', 'writer', '--base', 'origin/main', '--from', f.project,
      ...(explicit ? ['--repo', member] : [])];
    const cwd = explicit ? f.project : nested;
    const refused = await f.run(args.map(arg => arg === 'origin/main' ? 'control-only' : arg), cwd);
    expect(refused.code, refused.stdout + refused.stderr).toBe(1);
    expect(refused.stdout).toContain(`base "control-only" does not resolve to a commit in source repository ${JSON.stringify(member)}`);
    await expect(readFile(path.join(f.target, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.git(['for-each-ref', '--format=%(refname)', 'refs/heads/writer'], member)).toBe('');
    const prepared = await f.run(args, cwd);
    expect(prepared.code, prepared.stdout + prepared.stderr).toBe(0);
    expect(prepared.stdout.trim()).toBe(`ready ${JSON.stringify(f.target)} repo ${JSON.stringify(member)} base ${base}`);
    expect(f.git(['rev-parse', 'HEAD'], f.target)).toBe(base);
    expect(await readFile(path.join(f.target, 'member.txt'), 'utf8')).toBe('member history only\n');
    await expect(readFile(path.join(f.target, 'README.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.git(['for-each-ref', '--format=%(refname)', 'refs/heads/writer'])).toBe('');
    const config = JSON.parse(await readFile(path.join(f.target, '.aiwg/aiwg.config'), 'utf8'));
    const control = JSON.parse(await readFile(path.join(f.project, '.aiwg/aiwg.config'), 'utf8'));
    expect(config.parallelism).toEqual(control.parallelism);
    const gitDir = f.git(['rev-parse', '--absolute-git-dir'], f.target);
    const receipt = JSON.parse(await readFile(path.join(gitDir, 'aiwg-worker-tree.json'), 'utf8'));
    expect(receipt).toMatchObject({ repo: member, control: f.project, base });
    const again = await f.run(args, cwd);
    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect(again.stdout.trim()).toBe(`${prepared.stdout.trim()} unchanged`);
    // Removal runs from control; the receipt must select the member's Git registry.
    await f.unenroll();
    const removed = await f.run(['--remove-worker-tree', f.target]);
    expect(removed.code, removed.stdout + removed.stderr).toBe(0);
    expect(f.git(['worktree', 'list', '--porcelain'], member)).not.toContain(f.target);
    expect((await f.run(['--remove-worker-tree', f.target])).code).toBe(0);
  }, 120_000);

  it('removes a tree whose receipt predates the recorded source repository (#4637 compatibility)', async () => {
    const f = await fixture();
    const prepared = await f.prepare(f.target, 'legacy');
    expect(prepared.code, prepared.stdout + prepared.stderr).toBe(0);
    const gitDir = f.git(['rev-parse', '--absolute-git-dir'], f.target);
    const file = path.join(gitDir, 'aiwg-worker-tree.json');
    const { repo, ...legacy } = JSON.parse(await readFile(file, 'utf8'));
    expect(repo).toBe(f.project);
    await writeFile(file, JSON.stringify(legacy));
    await f.unenroll();
    const removed = await f.run(['--remove-worker-tree', f.target]);
    expect(removed.code, removed.stdout + removed.stderr).toBe(0);
    expect(f.git(['worktree', 'list', '--porcelain'])).not.toContain(f.target);
  }, 120_000);

  it('serializes concurrent processes with distinct explicitly injected host fixture keys', async () => {
    const f = await fixture();
    const targets = [0, 1, 2, 3].map(n => path.join(f.root, `writer-${n}`));
    const results = await Promise.all(targets.map((target, n) => f.prepare(target, `writer-${n}`)));
    for (const result of results) expect(result.code, result.stdout + result.stderr).toBe(0);
    const configs = await Promise.all(targets.map(async target =>
      JSON.parse(await readFile(path.join(target, '.aiwg/aiwg.config'), 'utf8'))));
    expect(new Set(configs.map(c => c.effects.project)).size).toBe(4);
    for (const config of configs) expect(config.effects).not.toHaveProperty('keyProvider');
    const keys = await Promise.all(targets.map(target => readFile(f.fixtureKeyPath(target), 'utf8')));
    expect(new Set(keys).size).toBe(4);
    for (const target of targets) {
      const resolved = await f.resolve(target);
      expect(resolved.code, resolved.stdout + resolved.stderr).toBe(0);
    }
  }, 120_000);

  it.each(['models.json', '.aiwg/aiwg.config'])('reports target drift without overwriting %s', async file => {
    const f = await fixture();
    expect((await f.prepare()).code).toBe(0);
    const filename = path.join(f.target, file);
    await writeFile(filename, 'person edited this\n');
    const result = await f.prepare();
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('drift');
    expect(await readFile(filename, 'utf8')).toBe('person edited this\n');
    const remove = await f.run(['--remove-worker-tree', f.target]);
    expect(remove.code).toBe(1);
    expect(await readFile(filename, 'utf8')).toBe('person edited this\n');
  }, 120_000);

  it('reports source drift and refuses unmanaged existing directories', async () => {
    const f = await fixture();
    expect((await f.prepare()).code).toBe(0);
    const models = path.join(f.project, 'models.json');
    await writeFile(models, '{}');
    const result = await f.prepare();
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('source drift');
    const unmanaged = path.join(f.root, 'unmanaged');
    await mkdir(unmanaged);
    await writeFile(path.join(unmanaged, 'personal'), 'keep');
    expect((await f.prepare(unmanaged, 'unmanaged')).code).toBe(1);
    expect(await readFile(path.join(unmanaged, 'personal'), 'utf8')).toBe('keep');
  }, 120_000);

  it('retains dirty work, then unenrolls and removes a clean tree and approval while retaining its registered key', async () => {
    const f = await fixture();
    expect((await f.prepare()).code).toBe(0);
    const config = JSON.parse(await readFile(path.join(f.target, '.aiwg/aiwg.config'), 'utf8'));
    await writeFile(path.join(f.target, 'README.md'), 'personal work');
    expect((await f.run(['--remove-worker-tree', f.target])).code).toBe(1);
    await writeFile(path.join(f.target, 'README.md'), 'Synthetic base\n');
    await f.unenroll();
    const result = await f.run(['--remove-worker-tree', f.target]);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(config.effects).not.toHaveProperty('keyProvider');
    expect((await readFile(f.fixtureKeyPath(f.target), 'utf8')).length).toBeGreaterThan(0);
    const approvals = JSON.parse(await readFile(path.join(f.config, 'worker-installations.json'), 'utf8'));
    expect(approvals.registrations.some((r: any) => r.installation.cwd === f.target)).toBe(false);
    expect((await f.run(['--remove-worker-tree', f.target])).code).toBe(0);
  }, 120_000);

  it('removes a prepared tree after the real launch deployment writer refreshes installation stamps', async () => {
    const f = await fixture();
    expect((await f.prepare()).code).toBe(0);
    const configFile = path.join(f.target, '.aiwg/aiwg.config');
    const before = JSON.parse(await readFile(configFile, 'utf8'));
    const models = await readFile(path.join(f.target, 'models.json'), 'utf8');
    // The use handler called by launch context deployment uses these same APIs.
    // Execute the installed writer with disposable HOME/config, not the host's.
    await exec(process.execPath, ['--input-type=module', '-e', `
      import { readFile } from 'node:fs/promises';
      import { updateInstalled, writeAiwgConfig } from ${JSON.stringify(pathToFileURL(path.join(f.installed, 'dist/src/config/aiwg-config.js')).href)};
      const config = JSON.parse(await readFile('.aiwg/aiwg.config', 'utf8'));
      const record = config.installed['aiwg-utils'];
      updateInstalled(config, 'aiwg-utils', 'codex', record.deployedTo.codex,
        { version: '2026.11.11', source: record.source });
      await writeAiwgConfig(process.cwd(), config);
    `], { cwd: f.target, env: f.env, timeout: 60_000, killSignal: 'SIGKILL' });
    const after = JSON.parse(await readFile(configFile, 'utf8'));
    expect(after.installed['aiwg-utils'].version).toBe('2026.11.11');
    expect(after.installed['aiwg-utils'].installedAt).not.toBe(before.installed['aiwg-utils'].installedAt);
    expect(await readFile(path.join(f.target, 'models.json'), 'utf8')).toBe(models);
    const again = await f.prepare();
    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect(again.stdout).toContain('unchanged');
    await f.unenroll();
    const result = await f.run(['--remove-worker-tree', f.target]);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    await expect(readFile(configFile)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(after.effects).not.toHaveProperty('keyProvider');
    expect((await readFile(f.fixtureKeyPath(f.target), 'utf8')).length).toBeGreaterThan(0);
    const approvals = JSON.parse(await readFile(path.join(f.config, 'worker-installations.json'), 'utf8'));
    expect(approvals.registrations.some((r: any) => r.installation.cwd === f.target)).toBe(false);
  }, 120_000);

  it('names an operator edit and retains the tree, key and approvals', async () => {
    const f = await fixture();
    expect((await f.prepare()).code).toBe(0);
    const filename = path.join(f.target, '.aiwg/aiwg.config');
    const config = JSON.parse(await readFile(filename, 'utf8'));
    config.installed['aiwg-utils'].installedAt = '2026-12-02T01:04:04.866Z';
    config.parallelism.clis.codex.extraWritableRoots = ['/private/operator-value'];
    await writeFile(filename, JSON.stringify(config));
    const approvals = await readFile(path.join(f.config, 'worker-installations.json'), 'utf8');
    const key = await readFile(f.fixtureKeyPath(f.target), 'utf8');
    const result = await f.run(['--remove-worker-tree', f.target]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('.aiwg/aiwg.config#/parallelism/clis/codex/extraWritableRoots');
    expect(result.stdout + result.stderr).not.toContain('/private/operator-value');
    expect(await readFile(filename, 'utf8')).toBe(JSON.stringify(config));
    expect(config.effects).not.toHaveProperty('keyProvider');
    expect(await readFile(f.fixtureKeyPath(f.target), 'utf8')).toBe(key);
    expect(await readFile(path.join(f.config, 'worker-installations.json'), 'utf8')).toBe(approvals);
  }, 120_000);

  it('retains a clean enrolled tree and names the required unenrollment before removing authority', async () => {
    const f = await fixture();
    expect((await f.prepare()).code).toBe(0);
    const config = await readFile(path.join(f.target, '.aiwg/aiwg.config'), 'utf8');
    const key = await readFile(f.fixtureKeyPath(f.target), 'utf8');
    const approvals = await readFile(path.join(f.config, 'worker-installations.json'), 'utf8');
    const result = await f.run(['--remove-worker-tree', f.target]);
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain('HOST_PROJECT_UNENROLL_REQUIRED');
    expect(result.stdout + result.stderr).toContain("'--interactive'");
    expect(result.stdout + result.stderr).toContain('Registered key material is retained.');
    expect(await readFile(path.join(f.target, '.aiwg/aiwg.config'), 'utf8')).toBe(config);
    expect(await readFile(f.fixtureKeyPath(f.target), 'utf8')).toBe(key);
    expect(await readFile(path.join(f.config, 'worker-installations.json'), 'utf8')).toBe(approvals);
    expect(f.git(['worktree', 'list', '--porcelain'])).toContain(f.target);
  }, 120_000);
});
