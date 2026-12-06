// Validate narrow opt-in permissions and their qualification identity offline.
import { mkdtemp, mkdir, symlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeCodexSandboxSettings, codexSandboxArgs, codexSandboxSettingsMatch,
  stripCodexSandboxArgs, NIX_DAEMON_SOCKET } from '../../../src/config/codex-worker-sandbox.mjs';
import { validateParallelismConfig } from '../../../src/config/worker-parallelism.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'aiwg-cache-permissions-')); roots.push(root);
  const home = path.join(root, 'home'); await mkdir(home);
  return { root, home, cache: path.join(home, '.cache/nix') };
}

describe('Codex cache permissions', () => {
  it('is opt-in and canonicalizes a missing ~-relative cache', async () => {
    const { home, cache } = await fixture();
    expect(normalizeCodexSandboxSettings({}, home)).toEqual({ extraWritableRoots: [], nixDaemonSocket: false });
    expect(normalizeCodexSandboxSettings({ extraWritableRoots: ['~/.cache/nix'] }, home).extraWritableRoots).toEqual([cache]);
    expect(codexSandboxArgs()).toEqual(['-s', 'workspace-write']);
    expect(codexSandboxArgs(undefined, 'external')).toEqual(['-s', 'danger-full-access']);
    expect(codexSandboxArgs(undefined, 'read-only')).toEqual(['-s', 'read-only']);
  });
  it.each(['/', '/home', '/var', '/tmp', '/nix/store/cache', '/etc/a/b', '/proc/a/b',
    '/home/another/cache', '.', 'cache/nix', '$HOME/.cache/nix', '~', '~someone/.cache/nix', '/tmp/a/../..', '/tmp/a/\0bad'])
  ('rejects broad, relative or invalid root %s', async root => {
    const { home } = await fixture();
    expect(() => normalizeCodexSandboxSettings({ extraWritableRoots: [root] }, home)).toThrow();
  });
  it('rejects HOME, its ancestors, aliases, files, duplicates and malformed options', async () => {
    const { root, home, cache } = await fixture();
    const alias = path.join(root, 'alias'); await symlink(home, alias);
    await writeFile(path.join(root, 'file'), 'fixture');
    for (const extraWritableRoots of [[home], [root], [alias], [path.join(root, 'file')], [cache, cache], Array(17).fill(cache), [null], 'bad']) {
      expect(() => normalizeCodexSandboxSettings({ extraWritableRoots } as any, home)).toThrow();
    }
    expect(() => normalizeCodexSandboxSettings({ nixDaemonSocket: NIX_DAEMON_SOCKET } as any, home)).toThrow();
  });
  it('validates through the existing parallelism owner and rejects non-Codex adapters', async () => {
    const { cache } = await fixture();
    const cli = { adapter: 'providers:codex', accountScope: 'test', quotaScope: 'test', extraWritableRoots: [cache], nixDaemonSocket: true };
    expect(validateParallelismConfig({ clis: { codex: cli } })).toEqual([]);
    expect(validateParallelismConfig({ clis: { codex: { ...cli, adapter: 'providers:muse' } } })).not.toEqual([]);
    for (const root of ['/', '/tmp']) {
      expect(validateParallelismConfig({ clis: { codex: { ...cli, extraWritableRoots: [root] } } })).not.toEqual([]);
    }
    expect(validateParallelismConfig({ clis: { codex: { ...cli, nixDaemonSocket: '/tmp/socket' } } })).not.toEqual([]);
  });
  it('binds additions, changes, removals and home expansion in approval identity', async () => {
    const { home, cache } = await fixture();
    const recorded = normalizeCodexSandboxSettings({ extraWritableRoots: [cache], nixDaemonSocket: true }, home);
    expect(codexSandboxSettingsMatch(recorded, recorded)).toBe(true);
    expect(codexSandboxSettingsMatch(recorded, {})).toBe(false);
    expect(codexSandboxSettingsMatch(recorded, { ...recorded, nixDaemonSocket: false })).toBe(false);
    expect(codexSandboxSettingsMatch(recorded, { ...recorded, extraWritableRoots: [] })).toBe(false);
    expect(codexSandboxSettingsMatch(recorded, { ...recorded, extraWritableRoots: [path.join(home, '.cache/other')] })).toBe(false);
    expect(codexSandboxSettingsMatch(recorded, { ...recorded, extraWritableRoots: [cache, path.join(home, '.cache/other')] })).toBe(false);
    expect(codexSandboxSettingsMatch(undefined, recorded)).toBe(false);
    expect(codexSandboxSettingsMatch(undefined, {})).toBe(true);
  });
  it('renders only the Nix socket and preserves the native control grammar', async () => {
    const { cache } = await fixture();
    const settings = { extraWritableRoots: [cache], nixDaemonSocket: true };
    const args = codexSandboxArgs(settings, 'workspace-write', false, '0.163.0');
    expect(args).toContain(`permissions.aiwg-nix-worker={extends=":workspace",filesystem={},network={enabled=true,domains={},unix_sockets={"${NIX_DAEMON_SOCKET}"="allow"}}}`);
    expect(args.slice(-2)).toEqual(['--add-dir', cache]);
    const base = ['--no-daemon', 'exec', ...args, '-'];
    expect(stripCodexSandboxArgs(base, 'workspace-write')).toEqual(['--no-daemon', 'exec', '-s', 'workspace-write', '-']);
    expect(() => stripCodexSandboxArgs(base, 'read-only')).toThrow();
    expect(() => stripCodexSandboxArgs([...base, '-c', 'default_permissions="aiwg-nix-worker"'], 'workspace-write')).toThrow();
    expect(() => stripCodexSandboxArgs([...base, '-s', 'danger-full-access'], 'workspace-write')).toThrow();
    expect(() => codexSandboxArgs(settings, 'workspace-write', false, '0.161.0')).toThrow(/0.163/);
    expect(() => codexSandboxArgs(settings, 'read-only')).toThrow(/workspace-write/);
    expect(() => codexSandboxArgs(settings, 'external')).toThrow(/workspace-write/);
    expect(codexSandboxArgs(settings, 'workspace-write', true)).toContain(`permissions.aiwg-nix-worker.filesystem={"${cache}"="write"}`);
    expect(codexSandboxArgs({ extraWritableRoots: [cache] }, 'workspace-write', true)).toContain(`sandbox_workspace_write.writable_roots=["${cache}"]`);
    expect(stripCodexSandboxArgs(['--no-daemon', 'exec', '-s', 'workspace-write', '--add-dir', cache, '-'], 'workspace-write')).toEqual(['--no-daemon', 'exec', '-s', 'workspace-write', '-']);
  });
  it('rejects symlink escapes, duplicate aliases and non-directory ancestors', async () => {
    const { root, home, cache } = await fixture();
    await mkdir(cache, { recursive: true });
    expect(normalizeCodexSandboxSettings({ extraWritableRoots: [cache] }, home).extraWritableRoots).toEqual([cache]);
    await symlink(cache, path.join(root, 'cache-alias'));
    await symlink('/', path.join(root, 'root-alias'));
    await writeFile(path.join(root, 'file'), 'fixture');
    for (const extraWritableRoots of [[cache, path.join(root, 'cache-alias')], [path.join(root, 'root-alias')],
      [path.join(root, 'file/child')], [path.join(home, '.cache')]]) {
      expect(() => normalizeCodexSandboxSettings({ extraWritableRoots }, home)).toThrow();
    }
    const other = path.join(root, 'other-cache');
    const a = normalizeCodexSandboxSettings({ extraWritableRoots: [cache, other] }, home);
    const b = normalizeCodexSandboxSettings({ extraWritableRoots: [other, cache] }, home);
    expect(a).toEqual(b);
  });
  it('requires the complete restricted profile, including proxy enforcement', () => {
    const args = codexSandboxArgs({ nixDaemonSocket: true }, 'workspace-write', false, '0.163.0');
    expect(codexSandboxArgs({ nixDaemonSocket: true }, 'workspace-write', true)).not.toContain('--add-dir');
    expect(() => codexSandboxArgs({ nixDaemonSocket: true })).toThrow(/0.163/);
    for (const removed of ['features.network_proxy=true', 'default_permissions="aiwg-nix-worker"']) {
      const changed = args.filter((_, index) => args[index] !== removed && args[index + 1] !== removed);
      expect(() => stripCodexSandboxArgs(changed, 'workspace-write')).toThrow(/Ambiguous/);
    }
    const changedSocket = args.map(arg => arg.replace(NIX_DAEMON_SOCKET, '/tmp/other.sock'));
    expect(() => stripCodexSandboxArgs(changedSocket, 'workspace-write')).toThrow(/Ambiguous/);
    expect(() => stripCodexSandboxArgs(['--add-dir', '/'], 'workspace-write')).toThrow();
    expect(() => stripCodexSandboxArgs(['--add-dir'], 'workspace-write')).toThrow();
  });

});
