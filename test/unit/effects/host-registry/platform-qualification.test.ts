// Simulated platforms prove refusal before keys or host authority, without claiming native qualification.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { signingPreflight } from '../../../../src/effects/host-registry/environment.mjs';
import { signingPlatformRefusal, MACOS_SIGNING_QUALIFIED } from '../../../../src/effects/host-registry/platform-qualification.mjs';
import { registryStatus } from '../../../../src/effects/host-registry/status.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { verificationHostContext } from '../../../../src/security/trust-host-read.mjs';
import { guardJevCredential } from '../../../../src/effects/host-registry/jev-guard.mjs';
import { artifactVerifyHandler } from '../../../../src/cli/handlers/artifact-verify.js';
import { recheckWorkerRoleBinding } from '../../../../src/roles/worker.js';
import { byteDigest } from '../../../../src/effects/host-registry/inventory.js';
let home: string, workspace: string, restore: () => void, platform: typeof runtime.platform;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'platform-qualification-')); workspace = join(home, 'workspace');
  mkdirSync(join(workspace, '.aiwg'), { recursive: true, mode: 0o700 });
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); platform = runtime.platform;
  runtime.platform = () => 'darwin'; vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  // Synthetic macOS ACL metadata; storage identity comes from the existing unit FS adapter.
  vi.spyOn(runtime, 'exec').mockReturnValue('drwx------ 1 fixture fixture 0 Dec 16 fixture\n');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); restore(); runtime.platform = platform; rmSync(home, { recursive: true, force: true }); });
describe('release platform qualification', () => {
  it('refuses macOS signing with exit 2 and the exact operator message', () => {
    expect(MACOS_SIGNING_QUALIFIED).toBe(false);
    expect(() => signingPreflight({}, false, [])).toThrow(signingPlatformRefusal()!.message);
    try { signingPreflight({}, false, []); } catch (error) {
      expect(error).toMatchObject({ code: 'MACOS_SIGNING_NOT_QUALIFIED', exitCode: 2 });
    }
    expect(existsSync(join(home, '.config'))).toBe(false);
  });
  it('returns the macOS reason in status and CLI signing output', async () => {
    expect(await registryStatus(workspace)).toMatchObject({ reason: 'MACOS_SIGNING_NOT_QUALIFIED', reasonDetail: signingPlatformRefusal()!.message, exitCode: 2 });
    const result = await registryKeysCommand({ cwd: workspace, args: ['keys', 'init', '--workspace', workspace, '--interactive', '--json', '--subsystem', 'custom'] } as any);
    expect(result!.exitCode).toBe(2);
    expect(JSON.parse(result!.message!)).toMatchObject({ reason: 'MACOS_SIGNING_NOT_QUALIFIED' });
    expect(existsSync(join(home, '.config'))).toBe(false);
  });
  it('refuses signed-role launch before opening any bundle or registry', async () => {
    await expect(recheckWorkerRoleBinding({ accessRole: { name: 'fixture', bundlePath: '/missing', bundleDigest: 'missing' }, cwd: workspace } as any))
      .rejects.toMatchObject({ code: 'MACOS_SIGNING_NOT_QUALIFIED', exitCode: 2 });
    await expect(recheckWorkerRoleBinding({ cwd: workspace } as any)).resolves.toBeUndefined();
  });
  it('keeps public verification, unsigned help and absent-registry Jev available', async () => {
    expect(verificationHostContext(workspace, 'root', 'state', Buffer.alloc(0), undefined).mode).toBe('public-read-only');
    expect(await guardJevCredential({ origin: 'https://vault.example', role: 'fixture', mount: 'kv', path: 'fixture/token' })).toBe('absent');
    expect((await artifactVerifyHandler.help!({} as any)).exitCode).toBe(0);
    expect(existsSync(join(home, '.config'))).toBe(false);
  });
  it('prepares a complete adoption dry-run without enabling signing or creating host authority', async () => {
    const keyPath = join(home, 'private-key-must-never-be-opened');
    const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path: keyPath } } }));
    writeFileSync(join(workspace, '.aiwg/aiwg.config'), config);
    const result = await registryKeysCommand({ cwd: workspace, args: ['keys', 'adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture',
      '--expected-config-digest', byteDigest(config), '--expected-registry-digest', 'absent', '--trust', 'none', '--dry-run', '--json',
      ...['review', 'job', 'delivery'].flatMap(s => ['--subsystem', s, '--dormant']),
      '--subsystem', 'custom', '--id', 'fixture-custom', '--kind', 'file', '--path', keyPath, '--confirm-loaded-key'] } as any);
    expect(result!.exitCode, result!.message).toBe(0);
    expect(JSON.parse(result!.message!)).toMatchObject({ reason: 'PLAN_PREPARED', status: 'draft', localAuthority: false });
    expect(existsSync(join(home, '.config'))).toBe(false);
    expect(existsSync(keyPath)).toBe(false);
    expect(() => signingPreflight({}, false, [])).toThrow('Signing on macOS is not qualified yet');
  });
  it('uses the canonical Windows tracker in status and signing refusal', async () => {
    runtime.platform = () => 'win32';
    const message = 'Signing on Windows is not supported yet. See https://git.integrolabs.net/roctinam/aiwg/issues/5041.';
    expect(() => signingPreflight({}, false, [])).toThrow(message);
    expect(await registryStatus(workspace)).toMatchObject({ reason: 'WINDOWS_SIGNING_UNSUPPORTED', reasonDetail: message, exitCode: 2 });
  });
});
