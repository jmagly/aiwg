// Cross-cwd resolution must preserve conductor trust and explain exact workspace scope.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
it('explains invoking cwd versus qualified scope when resolving a qualified child from its parent (#4869)', async () => {
  const f = await doctorWorkerCliFixture(); roots.push(f.root);
  const child = path.join(f.project, 'child');
  await mkdir(path.join(child, '.aiwg'), { recursive: true });
  for (const name of ['.aiwg/aiwg.config', '.aiwg-location', 'models.json', 'brief.txt']) {
    await writeFile(path.join(child, name), await readFile(path.join(f.project, name)));
  }
  const run = async (cwd: string, entry: string, args: string[]) => {
    try { return { code: 0, ...await exec(process.execPath, [entry, ...args], { cwd, env: f.env, timeout: 60_000 }) }; }
    catch (error: any) { return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }; }
  };
  for (const cwd of [f.project, child]) {
    const approved = await run(cwd, path.join(f.installed, 'bin/aiwg.mjs'), ['doctor', '--probe-workers', '--qualify', '--cli', 'codex', '--yes', '--json']);
    expect(approved.code, approved.stdout + approved.stderr).toBe(0);
    expect(JSON.parse(approved.stdout).qualification.status).toBe('recorded');
  }
  const args = ['resolve', '--role', 'coding', '--task', 'implementation', '--group', 'workers',
    '--brief', path.join(child, 'brief.txt'), '--workdir', child, '--final-output', path.join(child, 'result.json'), '--format', 'json'];
  const parent = await run(f.project, path.join(f.root, 'models.mjs'), args);
  expect(parent.code, parent.stdout + parent.stderr).toBe(2);
  const plan = JSON.parse(parent.stdout);
  expect(plan.invocation).toBeUndefined();
  const diagnostic = plan.diagnostics.find((row: any) => row.reason === 'qualified_workspace_mismatch');
  expect(diagnostic).toMatchObject({ code: 'OG_CONFIG_REFERENCE', pointer: '/request/workdir' });
  expect(diagnostic.message).toContain(`invoking cwd=${JSON.stringify(f.project)}`);
  expect(diagnostic.message).toContain(`qualified scope=${JSON.stringify(f.project)}`);
  expect(diagnostic.message).toContain(`requested workdir=${JSON.stringify(child)}`);
  expect(diagnostic.message).toContain('Run models resolve from the requested workdir if it is already qualified');
  expect(diagnostic.message).toContain('signing trust');
  const inside = await run(child, path.join(f.root, 'models.mjs'), args);
  expect(inside.code, inside.stdout + inside.stderr).toBe(0);
  expect(JSON.parse(inside.stdout).invocation.cwd).toBe(child);
}, 120_000);
