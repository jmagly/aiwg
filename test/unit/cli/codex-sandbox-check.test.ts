import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkCodexWorkerSandbox } from '../../../tools/cli/worker-qualification.mjs';

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFile: vi.fn(),
}));

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
beforeEach(() => { vi.mocked(execFile).mockReset(); });

describe('Codex model-free qualification sandbox check', () => {
  it('reports external as skipped without starting a subprocess', async () => {
    expect(await checkCodexWorkerSandbox({ executable: '/fixture/codex', cwd: '/fixture/tree',
      environment: {}, sandbox: 'external' })).toMatchObject({ status: 'skipped', reason: expect.stringContaining('disabled') });
    expect(execFile).not.toHaveBeenCalled();
  });
  it('runs a bounded shell no-op with only the supplied worker environment', async () => {
    vi.mocked(execFile).mockImplementation(((...args: any[]) => {
      args.at(-1)(null, '', '');
    }) as any);
    const environment = { PATH: '/usr/bin:/bin', HOME: '/fixture/home' };
    expect(await checkCodexWorkerSandbox({ executable: '/fixture/codex', cwd: '/fixture/tree', environment })).toEqual({ status: 'passed' });
    expect(execFile).toHaveBeenCalledExactlyOnceWith('/fixture/codex', [
      'sandbox', '-c', 'sandbox_mode="workspace-write"',
      '-c', 'sandbox_workspace_write.network_access=false', '--', '/bin/sh', '-c', 'true',
    ], { cwd: '/fixture/tree', env: environment, timeout: 10_000,
      maxBuffer: 64 * 1024, killSignal: 'SIGKILL' }, expect.any(Function));
  });

  it.each(['exit failure', 'timeout', 'output limit'])('blocks approval and redacts subprocess output on %s', async reason => {
    vi.mocked(execFile).mockImplementation(((...args: any[]) => {
      args.at(-1)(Object.assign(new Error('synthetic-secret'), { reason }), 'synthetic-secret', 'synthetic-secret');
    }) as any);
    await expect(checkCodexWorkerSandbox({ executable: '/fixture/codex', cwd: '/fixture/tree',
      environment: { PATH: '/usr/bin:/bin' } })).rejects.toThrow(
      'Codex sandbox no-op check failed; verify PATH and host sandbox support before qualifying again');
  });
});


describe('flake-only Nix readiness', () => {
  it.each([false, true])('reports the sandbox Nix result (available=%s)', async available => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'aiwg-nix-probe-')); roots.push(cwd);
    await writeFile(path.join(cwd, 'flake.nix'), '{}');
    vi.mocked(execFile).mockImplementation(((...args: any[]) => {
      const command = args[1].at(-1);
      args.at(-1)(command === 'true' || available ? null : new Error('secret'), '', 'secret');
    }) as any);
    const result = await checkCodexWorkerSandbox({ executable: '/fixture/codex', cwd, environment: {} });
    expect(result).toMatchObject({ status: 'passed', nix: available ? 'available-in-sandbox' : 'unavailable-in-sandbox' });
    if (!available) expect(result.finding).toBe('nix: unavailable-in-sandbox');
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(execFile).toHaveBeenCalledTimes(2);
    const command = vi.mocked(execFile).mock.calls[1][1]!.at(-1);
    expect(command).toContain('--offline --no-write-lock-file');
    expect(command).not.toContain('nix run');
  });
  it('does not run Nix without flake.nix and uses the selected read-only sandbox', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'aiwg-no-flake-')); roots.push(cwd);
    vi.mocked(execFile).mockImplementation(((...args: any[]) => args.at(-1)(null, '', '')) as any);
    expect(await checkCodexWorkerSandbox({ executable: '/fixture/codex', cwd, environment: {}, sandbox: 'read-only' })).toEqual({ status: 'passed' });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(vi.mocked(execFile).mock.calls[0][1]).toContain('sandbox_mode="read-only"');
  });
  it('uses matching cache roots and the fixed socket profile in the Nix probe', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'aiwg-nix-profile-')); roots.push(cwd);
    await writeFile(path.join(cwd, 'flake.nix'), '{}');
    vi.mocked(execFile).mockImplementation(((...args: any[]) => args.at(-1)(null, '', '')) as any);
    await checkCodexWorkerSandbox({ executable: '/fixture/codex', cwd, environment: {},
      codexSandbox: { extraWritableRoots: [path.join(cwd, 'cache')], nixDaemonSocket: true } });
    for (const call of vi.mocked(execFile).mock.calls) {
      expect(call[1]).toContain('default_permissions="aiwg-nix-worker"');
      expect(call[1]).toContain(`permissions.aiwg-nix-worker.filesystem={"${cwd}/cache"="write"}`);
    }
  });
});
