import { installAccountSigning } from '../../helpers/account-signing.js';
// Exercises authorization verification with empty, signed and damaged local ledgers.
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorizationCli } from '../../../src/config/authorization-cli.js';
import { effectSession, openLedger } from '../../../src/effects/host.js';
import { recordAuthorizationGrant } from '../../../src/effects/authorization-store.js';
import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});
it('verifies an empty authorization ledger through config authorization', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aiwg-grant-verify-')); dirs.push(dir);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  await expect(authorizationCli(['verify', '--target', dir], dir)).resolves.toBeUndefined();
  expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ ok: true, grants: 0 });
});

it('verifies a signed grant and exits with integrity failure for damaged history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aiwg-grant-verify-')); dirs.push(dir);
  vi.stubEnv('NODE_ENV', 'test');
  installAccountSigning('a'.repeat(64));
  const ledger = openLedger(await effectSession(dir, 'custom'));
  await recordAuthorizationGrant(ledger, grantFixture());
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  await authorizationCli(['verify', '--target', dir], dir);
  expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ ok: true, grants: 1, exitCode: 0 });

  const file = join(ledger.paths().segments, 'cli.jsonl');
  const record = JSON.parse((await readFile(file, 'utf8')).trim());
  record.recordHash = `sha256:${'0'.repeat(64)}`;
  await writeFile(file, `${JSON.stringify(record)}\n`);
  await expect(authorizationCli(['verify', '--target', dir], dir)).rejects.toMatchObject({
    code: 'ERR_AUTHORIZATION_INTEGRITY', exitCode: 6,
  });
  expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({
    ok: false, exitCode: 6, failures: expect.arrayContaining([
      expect.objectContaining({ reason: 'record-hash-mismatch' }),
    ]),
  });
});
