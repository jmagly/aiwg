import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { rolesHandler } from '../../../src/cli/handlers/roles.js';
import * as operations from '../../../src/policy/authorization-operations.js';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
const cleanups: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); cleanups.splice(0).forEach(fn => fn()); });
async function fixture() { const f = await signedRoleFixture(); cleanups.push(f.h.cleanup); return f; }
it('registers the actual CLI and previews without a TTY or grant creation', async () => {
  const f = await fixture();
  const env = { ...process.env, HOME: f.h.dir, XDG_CONFIG_HOME: join(f.h.dir, '.config'), AIWG_NO_UPDATE_CHECK: '1' };
  const result = await promisify(execFile)(process.execPath, [resolve('bin/aiwg.mjs'), 'roles', 'compile',
    resolve('agentic/code/frameworks/ops-complete/templates/roles/research.yaml'), '--preview'], { cwd: f.h.dir, env, timeout: 20_000 });
  expect(JSON.parse(result.stdout)).toMatchObject({ name: 'research', permissions: { sandbox: 'read-only' } });
  await expect(promisify(execFile)(process.execPath, [resolve('bin/aiwg.mjs'), 'roles', 'compile', 'missing.yaml', '--agent'],
    { cwd: f.h.dir, env, timeout: 20_000 })).rejects.toMatchObject({ code: 2 });
});
it('compiles and verifies an approved assignment and refuses overwriting a bundle', async () => {
  const f = await fixture(); vi.spyOn(operations, 'authorizationReadLedger').mockResolvedValue(f.ledger);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const yaml = join(f.h.dir, 'role.yaml'); const output = join(f.h.dir, 'role.json'); await writeFile(yaml, f.yaml);
  const ctx = (args: string[]) => ({ args, rawArgs: ['roles', ...args], cwd: f.h.dir, frameworkRoot: resolve('.') });
  const assignment = ['--agent', f.assignment.agent, '--repo', f.assignment.repo, '--environment', f.assignment.environment];
  const args = ['compile', yaml, ...assignment, '--grant-id', f.grant.grantId, '--output', output];
  expect((await rolesHandler.execute(ctx(args))).exitCode).toBe(0);
  const bytes = await readFile(output, 'utf8'); expect(JSON.parse(bytes)).toEqual(f.bundle);
  expect((await rolesHandler.execute(ctx(['verify', '--bundle', output, ...assignment]))).exitCode).toBe(0);
  expect((await rolesHandler.execute(ctx(args))).exitCode).toBe(2); expect(await readFile(output, 'utf8')).toBe(bytes);
});
it('requires explicit values and cannot create grants through CLI flags', async () => {
  const f = await fixture();
  for (const args of [['compile', 'role.yaml'], ['compile', 'role.yaml', '--confirmed'], ['verify', '--bundle'], ['compile', 'role.yaml', '--preview', '--grant-id', 'g']]) {
    expect((await rolesHandler.execute({ args, rawArgs: ['roles', ...args], cwd: f.h.dir, frameworkRoot: resolve('.') })).exitCode).toBe(2);
  }
});
