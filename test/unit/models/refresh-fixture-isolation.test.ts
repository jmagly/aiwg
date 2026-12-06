// Refresh fixtures must never discover executable providers inherited from the host.
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { copyNode } from '../../helpers/copy-node.js';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';
import { writeExecutable } from '../../helpers/write-executable.js';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('records the fixture manager with standalone Node and no npm_execpath (#4774)', async () => {
  const f = await doctorWorkerCliFixture();
  roots.push(f.root);
  const nodeDirectory = path.join(f.root, 'standalone-node');
  await mkdir(nodeDirectory);
  const node = await copyNode(nodeDirectory);
  for (const directory of [nodeDirectory, f.env.PATH]) {
    await expect(access(path.join(directory, 'npm'))).rejects.toMatchObject({ code: 'ENOENT' });
  }
  const env: NodeJS.ProcessEnv = { ...f.env };
  delete env.npm_execpath;
  const { stdout } = await promisify(execFile)(node, [path.join(f.installed, 'bin/aiwg.mjs'),
    'models', 'refresh', '--provider', 'codex', '--json'],
  { cwd: f.project, env, timeout: 60_000, killSignal: 'SIGKILL' });
  expect(JSON.parse(stdout).providers).toContainEqual({ provider: 'codex', modelCount: 1 });
  const identity = JSON.parse(await readFile(path.join(f.config, 'installation.json'), 'utf8'));
  expect(identity).toMatchObject({ method: 'npm', managerExecutable: path.join(f.root, 'package-manager/npm') });
});

it('ignores an unrelated provider on the ambient PATH during public refresh', async () => {
  const host = await mkdtemp(path.join(tmpdir(), 'aiwg-ambient-provider-'));
  roots.push(host);
  const marker = path.join(host, 'invoked');
  await writeExecutable(path.join(host, 'opencode'), `#!${process.execPath}
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, 'unexpected discovery');
console.log(process.argv.includes('--version') ? '1.0.0' : 'synthetic/unrelated');
`);
  for (const command of ['cat', 'chmod']) await symlink(`/usr/bin/${command}`, path.join(host, command));
  vi.stubEnv('PATH', host);
  const f = await doctorWorkerCliFixture();
  roots.push(f.root);
  const refreshed = await f.run(['models', 'refresh', '--provider', 'codex', '--json']);
  expect(refreshed.code, refreshed.stdout + refreshed.stderr).toBe(0);
  await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' });
});
