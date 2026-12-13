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

  it.each([
    { reason: 'exit failure', code: 23, signal: null, killed: false, attempts: 1, outcome: 'failed' },
    { reason: 'timeout', code: null, signal: 'SIGKILL', killed: true, attempts: 2, outcome: 'timed out' },
    { reason: 'output limit', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', signal: 'SIGKILL', killed: true, attempts: 1, outcome: 'failed' },
  ])('blocks approval and redacts subprocess output on $reason', async failure => {
    vi.mocked(execFile).mockImplementation(((...args: any[]) => {
      args.at(-1)(Object.assign(new Error('raw-error-canary'), { ...failure,
        stderr: 'fixture refusal; token=synthetic-secret' }), 'stdout-canary', 'fixture refusal; token=synthetic-secret');
    }) as any);
    const error = await checkCodexWorkerSandbox({ executable: '/fixture/codex', cwd: '/fixture/tree',
      environment: { PATH: '/usr/bin:/bin' } }).catch((error: Error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain(`Codex sandbox no-op check ${failure.outcome}`);
    expect(error.message).toContain(`exit code=${JSON.stringify(failure.code)}, signal=${JSON.stringify(failure.signal)}`);
    expect(error.message).toContain('fixture refusal');
    expect(error.message).not.toMatch(/synthetic-secret|raw-error-canary|stdout-canary/);
    expect(execFile).toHaveBeenCalledTimes(failure.attempts);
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
    expect(result.nixRoutes).toEqual({ daemon: available ? 'available-in-sandbox' : 'unavailable-in-sandbox',
      prebuiltEntry: 'available-after-conductor-prebuild' });
    expect(result.findings).toContain(`nix: daemon route ${available ? 'available-in-sandbox' : 'unavailable-in-sandbox'}`);
    expect(result.findings).toContainEqual(expect.stringContaining('$AIWG_ROOT/docs/getting-started/worker-nix.md'));
    expect(result.message).toContain('Project test results remain unverified');
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(execFile).toHaveBeenCalledTimes(3);
    const command = vi.mocked(execFile).mock.calls[2][1]!.at(-1);
    expect(command).toContain('--offline --no-write-lock-file');
    expect(command).not.toContain('nix run');
  });
  it.each([false, true])('distinguishes metadata failure from the daemon and ineffective socket settings (socket=%s)', async socket => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'aiwg-nix-routes-')); roots.push(cwd);
    await writeFile(path.join(cwd, 'flake.nix'), '{}');
    for (const daemon of [false, true]) {
      vi.mocked(execFile).mockImplementation(((...args: any[]) => {
        const command = args[1].at(-1);
        args.at(-1)(command === 'true' || daemon && command.includes('store info') ? null : new Error('secret'), '', 'secret');
      }) as any);
      const result = await checkCodexWorkerSandbox({ executable: '/fixture/codex', cwd, environment: {},
        codexSandbox: { nixDaemonSocket: socket } });
      expect(result.status).toBe('passed');
      expect(result.nix).toBe(daemon ? 'available-in-sandbox' : 'unavailable-in-sandbox');
      expect(result.nixMetadata).toBe('unavailable-in-sandbox');
      expect(result.findings.some((finding: string) => finding.includes('ineffective on this platform'))).toBe(socket && !daemon);
      expect(result.findings).toContain('nix: offline flake metadata unavailable in the worker sandbox');
      expect(result).not.toHaveProperty('finding');
      expect(JSON.stringify(result)).not.toContain('secret');
    }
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
