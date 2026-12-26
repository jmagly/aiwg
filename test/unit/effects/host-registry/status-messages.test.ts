// Exercise actual status/adoption/signing dispatch with isolated account metadata and synthetic keys.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { testKey } from '../helpers.js';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { HostRegistryError, filesystemMessage } from '../../../../src/effects/host-registry/errors.mjs';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { createEffectHandler } from '../../../../src/cli/handlers/effect.js';
import { registryStatusMessage } from '../../../../src/effects/host-registry/status-message.js';
import { byteDigest } from '../../../../src/effects/host-registry/inventory.js';
import { shellCommand } from '../../../../src/effects/host-registry/arguments.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';

let home: string, workspace: string, restore: () => void, config: Buffer, path: string;
const ctx = (args: string[]) => ({ cwd: workspace, args: ['keys', ...args] } as any);
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'status-messages-'));
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  workspace = join(home, "project's $local path"); path = join(home, 'private.key');
  mkdirSync(join(workspace, '.aiwg'), { recursive: true, mode: 0o700 });
  writeFileSync(path, testKey('a').export({ format: 'der', type: 'pkcs8' }).toString('base64'), { mode: 0o600 });
  config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path } } }));
  writeFileSync(join(workspace, '.aiwg/aiwg.config'), config, { mode: 0o600 });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); restore(); rmSync(home, { recursive: true, force: true }); });
const consent = { confirm: async () => {} };
function adoptArgs() {
  return ['adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--expected-config-digest', byteDigest(config),
    '--expected-registry-digest', 'absent', '--trust', 'none', '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant',
    '--subsystem', 'delivery', '--dormant', '--subsystem', 'custom', '--id', 'fixture-custom', '--kind', 'file', '--path', path, '--confirm-loaded-key'];
}

it.each([
  ['FS_OVERLAY_UNSUPPORTED', "containers aren't supported yet"],
  ['REGISTRY_USER_NAMESPACE', "containers aren't supported yet"],
  ['FS_IDENTITY_UNAVAILABLE', "AIWG can't identify this disk"],
  ['FS_TMPFS_UNSUPPORTED', 'temporary memory filesystem'],
  ['FS_NETWORK_UNSUPPORTED', 'network filesystem'],
  ['FS_BTRFS_SUBVOLUME_UNSUPPORTED', 'btrfs subvolumes'],
  ['FS_PROFILE_UNSUPPORTED', 'filesystem type or read-only mount'],
  ['FS_APFS_IDENTITY_UNAVAILABLE', "AIWG can't identify this APFS volume"],
  ['FS_IDENTITY_CHANGED', 'disk or directory changed'],
])('preserves %s and explains it in status, adopt and signing', async (code, cause) => {
  mkdirSync(join(home, '.config/aiwg/security'), { recursive: true, mode: 0o700 });
  runtime.volume = () => { throw new HostRegistryError(code); };
  const sentence = filesystemMessage(code);
  expect(sentence).toContain(cause);
  for (const args of [['status', '--workspace', workspace], [...adoptArgs(), '--interactive'], [...adoptArgs(), '--dry-run']]) {
    const result = await registryKeysCommand(ctx(args), {}, consent);
    const json = await registryKeysCommand(ctx([...args, '--json']), {}, consent);
    expect(result!.exitCode).toBe(6); expect(JSON.parse(json!.message!).reason).toBe(code);
    expect(result!.message).toContain(sentence);
    expect(result!.message!.split(sentence)).toHaveLength(2);
  }
  const signed = await createEffectHandler().execute({ cwd: workspace, args: ['intent', '--subsystem', 'custom', '--kind', 'x.fixture.test',
    '--target', 'x-test:refusal', '--payload-digest', `sha256:${'a'.repeat(64)}`, '--format', 'text'] } as any);
  expect(signed.exitCode).toBe(6); expect(signed.message).toContain(code); expect(signed.message).toContain(sentence);
  expect(existsSync(join(workspace, '.aiwg/effects'))).toBe(false);
  for (const verbose of [[], ['--verbose']]) {
    const result = await createEffectHandler().execute(ctx(['status', '--json', ...verbose]));
    expect(result.message).not.toContain(testKey('a').export({ format: 'der', type: 'pkcs8' }).toString('base64'));
  }
});

it.each([
  ['a filesystem errno', Object.assign(new Error('boom'), { code: 'ENOENT' })],
  ['a lowercase ledger code', Object.assign(new Error('boom'), { code: 'integrity' })],
])('keeps the generic reason for %s', async (_name, thrown) => {
  mkdirSync(join(home, '.config/aiwg/security'), { recursive: true, mode: 0o700 });
  runtime.volume = () => { throw thrown; };
  const json = await registryKeysCommand(ctx(['status', '--workspace', workspace, '--json']), {}, consent);
  expect(JSON.parse(json!.message!).reason).toBe('HOST_REGISTRY_UNAVAILABLE');
});

it('prints a copyable Next command with only necessary quoting', async () => {
  const text = await registryKeysCommand(ctx(['status', '--workspace', workspace]));
  const json = await registryKeysCommand(ctx(['status', '--workspace', workspace, '--json']));
  const next = text!.message!.split('\nNext: ')[1];
  const argv = JSON.parse(json!.message!).remediationArgv;
  expect(next).toBe(shellCommand(argv)); expect(next).toMatch(/^aiwg effect keys adopt --workspace /);
  const out = execFileSync('sh', ['-c', `sh -c 'printf "%s\\n" "$@"' _ ${next}`], { encoding: 'utf8', timeout: 10_000 });
  expect(out.split('\n').slice(0, -1)).toEqual(argv);
});

it.each(['--json', '--format'])('accepts %s for registry init and status, preserving no-root refusal', async flag => {
  const format = flag === '--json' ? [flag] : [flag, 'json'];
  const adopted = await registryKeysCommand(ctx([...adoptArgs(), '--interactive', ...format]), {}, consent);
  expect(adopted!.exitCode, adopted!.message).toBe(0);
  const view = await readRegistry();
  const init = await registryKeysCommand(ctx(['init', '--workspace', workspace, '--expected-registry-digest', view.digest,
    '--interactive', ...format, '--subsystem', 'custom']), {}, consent);
  expect(init!.exitCode, init!.message).toBe(0); expect(JSON.parse(init!.message!).operation).toBe('init');
  const result = await registryKeysCommand(ctx(['status', '--workspace', workspace, ...format]));
  expect(JSON.parse(result!.message!)).toMatchObject({ reason: 'HOST_PROJECT_ENROLLED_NO_ROOT', exitCode: 2 });
  const text = await registryKeysCommand(ctx(['status', '--workspace', workspace]));
  expect(text!.message!.split('\n')[0]).toContain("This project can't sign approvals: this project has no accepted trust root.");
});

it.each([
  ['HOST_PROJECT_ENROLLED', 0], ['HOST_PROJECT_NOT_ENROLLED', 2], ['HOST_ADOPTION_REQUIRED', 2],
  ['HOST_PROJECT_ENROLLED_NO_ROOT', 2], ['HOST_PROJECT_RETIRED', 2], ['HOST_TRANSACTION_PENDING', 5],
  ['EXPLICIT_INIT_REQUIRED', 2], ['HOST_ROOT_MISMATCH', 6], ['HOST_POLICY_REVIEW_REQUIRED', 1],
  ['ADMINISTRATIVE_PATH_UNUSABLE', 2], ['OPERATOR_ACTION_REQUIRED', 2],
] as const)('aligns the registry headline with %s exit %s', (reason, exitCode) => {
  expect(registryStatusMessage({ reason, exitCode })).toMatch(exitCode ? /^This project can't sign approvals/ : /^This project can sign approvals/);
});

it('inspect exposes the current registry digest in text and JSON for CAS enrollment', async () => {
  const adopted = await registryKeysCommand(ctx([...adoptArgs(), '--interactive', '--json']), {}, consent);
  expect(adopted!.exitCode, adopted!.message).toBe(0);
  const digest = (await readRegistry()).digest;
  const json = await registryKeysCommand(ctx(['inspect', '--workspace', workspace, '--json']));
  expect(JSON.parse(json!.message!).registryDigest).toBe(digest);
  const text = await registryKeysCommand(ctx(['inspect', '--workspace', workspace]));
  expect(text!.message).toContain('Registry digest: ' + digest);
});
