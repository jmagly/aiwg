// Verifies the no-TTY CLI route, explicit flags and sanitized failure behavior.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { authorizationCli } from '../../../src/config/authorization-cli.js';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aiwg-adoption-cli-'));
  vi.stubEnv('HOME', root); vi.stubEnv('XDG_CONFIG_HOME', join(root, '.config'));
  for (const key of ['AIWG_ARTIFACTS_PATH', 'AIWG_PROJECT_ARTIFACTS_PATH', 'AIWG_PROJECT_AIWG_DIR']) vi.stubEnv(key, '');
  await mkdir(join(root, '.aiwg')); await writeFile(join(root, '.aiwg/aiwg.config'), JSON.stringify(emptyConfig()));
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
it('prints a human summary by default and a full JSON plan with --json', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await authorizationCli(['adoption-plan'], root);
  expect(log.mock.calls[0][0]).toContain('No approval evidence was selected.');
  await authorizationCli(['adoption-plan', '--target', root, '--json'], root);
  expect(JSON.parse(log.mock.calls[1][0])).toMatchObject({ granted: false, grants: [], evidenceSelected: 0 });
});
it('accepts repeated explicitly selected evidence and plan-wide missing-scope flags', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  for (const file of ['a.json', 'b.json']) await writeFile(join(root, file), '{}');
  await authorizationCli(['adoption-plan', '--evidence-file', 'a.json', '--evidence-file', 'b.json', '--environment', 'local',
    '--expires-at', '2099-12-14T12:00:00.000Z', '--actor', 'operator', '--resource', 'README.md', '--json'], root);
  expect(JSON.parse(log.mock.calls[0][0]).evidenceSelected).toBe(2);
});
it.each([['--apply'], ['--target'], ['--environment', 'local', '--environment', 'test'], ['--json', '--json']])('rejects invalid flags %j', async (...args) => {
  await expect(authorizationCli(['adoption-plan', ...args], root)).rejects.toMatchObject({ code: 'ERR_AUTHORIZATION_ADOPTION_PLAN', exitCode: 2 });
});
it('fails with nonzero and no plan for malformed policy without echoing input values', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await writeFile(join(root, '.aiwg/aiwg.config'), '{"authorization":{"password":"SECRET_CANARY"}}');
  await expect(authorizationCli(['adoption-plan', '--json'], root)).rejects.toMatchObject({ exitCode: 2, message: expect.not.stringContaining('SECRET_CANARY') });
  expect(log).not.toHaveBeenCalled();
});
