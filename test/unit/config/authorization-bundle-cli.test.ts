import { installAccountSigning } from '../../helpers/account-signing.js';
// Flag-only offline verification retains the artifact verifier exit code vocabulary.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { authorizationCli } from '../../../src/config/authorization-cli.js';
import { bundleFixture } from '../../fixtures/effects/build-bundle-fixtures.js';
import { installAuthorizationRoot, authorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { effectSession, openLedger } from '../../../src/effects/host.js';
import { recordAuthorizationGrant } from '../../../src/effects/authorization-store.js';
import { writeCheckpoint } from '../../../src/effects/checkpoint.js';
import { memoryCheckpointSink } from '../../../src/effects/checkpoint-sinks.js';
import { testKeySeedHex } from '../effects/helpers.js';
import { decodeSegmentLine } from '../../../src/effects/records.js';

const dirs: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
it('verifies with only a bundle, pinned root and time in an empty directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bundle-cli-')); dirs.push(dir);
  const value = (await bundleFixture()), bundle = join(dir, 'bundle.json'), root = join(dir, 'root.json');
  await writeFile(bundle, JSON.stringify(value)); await writeFile(root, JSON.stringify(value.trustRoot));
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const args = ['verify', '--bundle', bundle, '--trust-root', root, '--at', '2026-09-24T10:00:02Z'];
  await authorizationCli(args, dir);
  expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ exitCode: 0, reason: 'VERIFIED' });
  // A historical evaluation time does not roll back the installed root's bootstrap clock.
  await installAuthorizationRoot(dir, authorizationRoot(), new Date().toISOString());
  await authorizationCli(['verify', '--bundle', bundle, '--at', '2026-09-24T10:00:02Z'], dir);
  expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ exitCode: 0, reason: 'VERIFIED' });
  value.inclusion.segments[0].lines[0].envelope.signatures[0].sig = Buffer.alloc(64).toString('base64');
  await writeFile(bundle, JSON.stringify(value));
  await expect(authorizationCli(args, dir)).rejects.toMatchObject({ exitCode: 26 });
  expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ reason: 'CHECKPOINT_INCLUSION_MISMATCH' });
  await writeFile(bundle, '{invalid');
  await expect(authorizationCli(args, dir)).rejects.toMatchObject({ exitCode: 27 });
  await rm(bundle);
  await expect(authorizationCli(args, dir)).rejects.toMatchObject({ exitCode: 28 });
});
it('exports through the CLI and verifies against the installed pinned root without ledger access', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bundle-export-cli-')); dirs.push(dir);
  vi.stubEnv('NODE_ENV', 'test'); installAccountSigning(testKeySeedHex('a'));
  const ledger = openLedger(await effectSession(dir, 'custom', { sink: memoryCheckpointSink() }));
  await installAuthorizationRoot(dir, authorizationRoot(), ledger.now());
  const decoded = decodeSegmentLine(JSON.stringify((await bundleFixture()).inclusion.segments[0].lines[0]));
  if ('failure' in decoded) throw new Error(decoded.failure);
  const grant = decoded.statement.predicate.authorizationGrant!; grant.expiresAt = 'until-revoked';
  await recordAuthorizationGrant(ledger, grant); await writeCheckpoint(ledger);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  await authorizationCli(['export', '--grant', grant.grantId, '--target', dir], dir);
  const bundle = join(dir, 'exported.json'); await writeFile(bundle, String(output.mock.calls.at(-1)![0]));
  await rm(ledger.paths().root, { recursive: true });
  await authorizationCli(['verify', '--bundle', bundle, '--target', dir], dir);
  expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ exitCode: 0, reason: 'VERIFIED' });
  await expect(authorizationCli(['verify', '--bundle', bundle, '--target', dir, '--at', '2029-01-01T00:00:00Z'], dir))
    .rejects.toMatchObject({ exitCode: 23 });
  expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ reason: 'ROOT_TIME_WINDOW' });
});
it.each([
  ['export'], ['export', '--grant'], ['export', '--grant', 'x', '--receipt', `sha256:${'a'.repeat(64)}`],
  ['verify', '--bundle'], ['verify', '--at', '2026-09-24T10:00:02Z'],
  ['verify', '--trust-root', '/root'],
])('rejects incomplete or conflicting flags: %j', async (...args) => {
  await expect(authorizationCli(args as string[])).rejects.toBeDefined();
});

it('verifies v2 offline only with independently supplied strict policy and a root pin', async () => {
  const { strictBundleFixture, strictAt } = await import('../../fixtures/effects/strict-approval.js');
  const dir = await mkdtemp(join(tmpdir(), 'strict-bundle-cli-')); dirs.push(dir);
  const value = await strictBundleFixture('/source/workspace'), bundle = join(dir, 'bundle.json'), root = join(dir, 'root.json');
  await writeFile(bundle, JSON.stringify(value)); await writeFile(root, JSON.stringify(value.trustRoot));
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const args = ['verify', '--bundle', bundle, '--trust-root', root, '--at', strictAt];
  await expect(authorizationCli(args, dir)).rejects.toMatchObject({ exitCode: 29 });
  await authorizationCli([...args, '--strict-workspace', '/source/workspace'], dir);
  expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ status: 'verified' });
  await expect(authorizationCli([...args, '--strict-workspace', '/other/workspace'], dir)).rejects.toMatchObject({ exitCode: 29 });
  await expect(authorizationCli([...args, '--role-resource', 'role:*'], dir)).rejects.toMatchObject({ exitCode: 2 });
});

it.each([
  ['--strict-workspace', 'relative'],
  ['--assignment-agent', 'researcher'],
  ['--strict-workspace', '/source', '--role-resource', `role:sha256:${'a'.repeat(64)}`],
  ['--strict-workspace', '/source', '--assignment-agent', 'researcher', '--assignment-repo', 'example/repo', '--assignment-environment', 'local'],
  ['--strict-workspace', '/source', '--role-resource', 'role:*', '--assignment-agent', 'researcher', '--assignment-repo', 'example/repo', '--assignment-environment', 'local'],
])('rejects incomplete verifier-owned strict policy: %j', async (...flags) => {
  await expect(authorizationCli(['verify', '--bundle', '/unused', ...flags as string[]])).rejects.toMatchObject({ exitCode: 2 });
});
it('passes a complete verifier-owned role assignment to the offline verifier', async () => {
  const { strictBundleFixture, strictAt } = await import('../../fixtures/effects/strict-approval.js');
  const dir = await mkdtemp(join(tmpdir(), 'strict-role-cli-')); dirs.push(dir);
  const value = await strictBundleFixture('/source'), bundle = join(dir, 'bundle.json'), root = join(dir, 'root.json');
  await writeFile(bundle, JSON.stringify(value)); await writeFile(root, JSON.stringify(value.trustRoot));
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  await expect(authorizationCli(['verify', '--bundle', bundle, '--trust-root', root, '--at', strictAt,
    '--strict-workspace', '/source', '--role-resource', `role:sha256:${'a'.repeat(64)}`, '--assignment-agent', 'researcher',
    '--assignment-repo', 'example/repo', '--assignment-environment', 'local'], dir)).rejects.toMatchObject({ exitCode: 29 });
  expect(JSON.parse(String(output.mock.calls.at(-1)![0])).reason).toBe('ROLE_ASSIGNMENT_MISMATCH');
  await expect(authorizationCli(['verify', '--strict-workspace', '/source'], dir)).rejects.toMatchObject({ exitCode: 2 });
});
