// Offline worktree preparation through the shipped ralph-external owner (#4623).
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';
import { installedHostResourceReaders } from '../../helpers/host-resource-handler.js';

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const f = await doctorWorkerCliFixture();
  roots.push(f.root);
  await symlink(execFileSync('which', ['git'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).trim(), path.join(f.root, 'fake-bin/git'));
  const git = (args: string[], cwd = f.project, input?: string) => execFileSync('git', args,
    { cwd, input, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' }).trim();
  git(['init', '-q']);
  const configPath = path.join(f.project, '.aiwg/aiwg.config');
  const config = await readFile(configPath, 'utf8');
  await writeFile(configPath, '{"version":"1"}\n');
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
  const run = async (args: string[]) => {
    try { return { code: 0, ...await exec(process.execPath,
      [path.join(f.installed, 'tools/ralph-external/index.mjs'), ...args],
      { cwd: f.project, env: f.env, timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 }) }; }
    catch (error: any) { return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }; }
  };
  const target = path.join(f.root, 'writer');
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
  return { ...f, git, base, run, target, prepare, resolve };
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
    expect(config.effects.keyProvider.path).not.toBe(control.effects.keyProvider.path);
    expect(config.effects.keyProvider.account).toMatch(/^worker-tree\//);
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

  it('serializes concurrent processes and gives every tree a distinct signing account and key', async () => {
    const f = await fixture();
    const targets = [0, 1, 2, 3].map(n => path.join(f.root, `writer-${n}`));
    const results = await Promise.all(targets.map((target, n) => f.prepare(target, `writer-${n}`)));
    for (const result of results) expect(result.code, result.stdout + result.stderr).toBe(0);
    const configs = await Promise.all(targets.map(async target =>
      JSON.parse(await readFile(path.join(target, '.aiwg/aiwg.config'), 'utf8'))));
    expect(new Set(configs.map(c => c.effects.keyProvider.account)).size).toBe(4);
    const keys = await Promise.all(configs.map(c => readFile(c.effects.keyProvider.path, 'utf8')));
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

  it('retains dirty work, then removes a clean tree, its key and its approval idempotently', async () => {
    const f = await fixture();
    expect((await f.prepare()).code).toBe(0);
    const config = JSON.parse(await readFile(path.join(f.target, '.aiwg/aiwg.config'), 'utf8'));
    await writeFile(path.join(f.target, 'README.md'), 'personal work');
    expect((await f.run(['--remove-worker-tree', f.target])).code).toBe(1);
    await writeFile(path.join(f.target, 'README.md'), 'Synthetic base\n');
    const result = await f.run(['--remove-worker-tree', f.target]);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    await expect(readFile(config.effects.keyProvider.path)).rejects.toMatchObject({ code: 'ENOENT' });
    const approvals = JSON.parse(await readFile(path.join(f.config, 'worker-installations.json'), 'utf8'));
    expect(approvals.registrations.some((r: any) => r.installation.cwd === f.target)).toBe(false);
    expect((await f.run(['--remove-worker-tree', f.target])).code).toBe(0);
  }, 120_000);
});
