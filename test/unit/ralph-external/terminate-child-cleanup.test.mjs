import { spawn as mockSpawn, spawnSync as mockSpawnSync } from 'child_process';
import { PassThrough } from 'node:stream';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('child_process', async importOriginal => {
  const original = await importOriginal();
  return { ...original, spawn: vi.fn(), spawnSync: vi.fn(original.spawnSync) };
});
const roots = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function failedChild(pid = undefined) {
  return Object.assign(new EventEmitter(), { pid, killed: false, exitCode: null, signalCode: null,
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true) });
}

describe('additional ChildProcess cleanup paths with failed spawns', () => {
  function fixture() {
    const child = failedChild();
    child.unref = vi.fn();
    mockSpawn.mockReturnValue(child);
    return child;
  }
  const enoent = () => Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });

  it.each(['overflow', 'timeout'])('model catalog %s keeps its failure status without signaling', async trigger => {
    const { runModelDiscoveryCommand } = await import('../../../src/models/model-discovery.ts');
    vi.useFakeTimers();
    const child = fixture();
    const pending = runModelDiscoveryCommand('/missing', [], { timeoutMs: 10 });
    if (trigger === 'overflow') child.stdout.emit('data', Buffer.alloc(8 * 1024 * 1024 + 1));
    else await vi.advanceTimersByTimeAsync(10);
    expect(await pending).toMatchObject({ exitCode: trigger === 'overflow' ? 1 : 124 });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('Codex discovery handles ENOENT without signaling its failed child', async () => {
    const { discoverCodexModels } = await import('../../../src/models/model-discovery.ts');
    const child = fixture();
    const pending = discoverCodexModels('/missing', 10, async () => ({ stdout: 'v1', stderr: '', exitCode: 0 }));
    // Version qualification is asynchronous; the app-server spawn follows it.
    await vi.waitFor(() => expect(child.listenerCount('error')).toBeGreaterThan(0));
    child.emit('error', enoent());
    expect(await pending).toMatchObject({ provider: 'codex', models: [] });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('credential command output limit keeps the failing exit result', async () => {
    const { defaultCommandRunner } = await import('../../../src/auth/credential-store.ts');
    const child = fixture();
    const pending = defaultCommandRunner('/missing', []);
    child.stdout.emit('data', Buffer.from('bounded output'));
    child.stderr.emit('data', Buffer.alloc(1024 * 1024 + 1));
    child.emit('close', -2);
    expect(await pending).toEqual({ exitCode: -2, stdout: 'bounded output', stderr: '' });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('forge CLI output limit reports oversized without signaling', async () => {
    const { cliForgeTransport } = await import('../../../src/tracker/forge-http.ts');
    const child = fixture();
    const pending = cliForgeTransport({ provider: 'github', hostname: 'fixture.invalid', binary: '/missing', maxResponseBytes: 1 })('/repos/fixture');
    const checked = expect(pending).rejects.toMatchObject({ code: 'oversized' });
    child.stdout.emit('data', Buffer.alloc(65_538));
    child.emit('close', -2);
    await checked;
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('git verifier output limit reports malformed without signaling', async () => {
    const { gitCommitVerifier } = await import('../../../src/effects/verifiers/git.ts');
    const child = fixture();
    const pending = gitCommitVerifier({ repoDir: process.cwd(), gitBinary: '/missing' }).verify({
      target: `git:${'a'.repeat(40)}`, expected: {}, context: {}, signal: new AbortController().signal,
    });
    const checked = expect(pending).rejects.toMatchObject({ reason: 'malformed-response' });
    child.stdout.emit('data', Buffer.alloc(4 * 1024 * 1024 + 1));
    child.emit('close', -2);
    await checked;
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('MCP CLI timeout refuses both cleanup signals and still rejects on time', async () => {
    const { runAiwgCli } = await import('../../../src/mcp/helpers.mjs');
    vi.useFakeTimers();
    const child = fixture();
    const checked = expect(runAiwgCli(['fixture'], { timeoutMs: 10 })).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(1010);
    await checked;
    expect(child.kill).not.toHaveBeenCalled();
  });

  it.each([undefined, 123])('script timeout signals only a valid PID through TERM and KILL and retains the failed handler result (%s)', async pid => {
    const { DefaultScriptRunner } = await import('../../../src/cli/handlers/script-runner.ts');
    vi.useFakeTimers();
    vi.stubEnv('AIWG_SIGKILL_DEADLINE_MS', '10000');
    const child = fixture();
    child.pid = pid;
    const pending = new DefaultScriptRunner(process.cwd()).run('missing.mjs', [], { timeout: 10 });
    await vi.advanceTimersByTimeAsync(9);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ exitCode: 124 });
    const term = pid === undefined ? [] : [['SIGTERM']];
    expect(child.kill.mock.calls).toEqual(term);
    await vi.advanceTimersByTimeAsync(9999);
    expect(child.kill.mock.calls).toEqual(term);
    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill.mock.calls).toEqual(pid === undefined ? [] : [['SIGTERM'], ['SIGKILL']]);
    child.emit('close', 124);
  });

  it('Grok headless launch failure refuses child and group signals', async () => {
    const { runGrokHeadless } = await import('../../../src/providers/grok-build-headless.ts');
    const child = fixture();
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const checked = expect(runGrokHeadless({ prompt: 'fixture', command: '/missing' })).rejects.toThrow('launch failed');
    child.emit('error', enoent());
    await checked;
    expect(child.kill).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  it('Grok ACP refuses close delivery and does not arm force-kill', async () => {
    const { GrokAcpClient } = await import('../../../src/providers/grok-build-acp.ts');
    vi.useFakeTimers();
    const child = fixture();
    const client = new GrokAcpClient({ cwd: process.cwd(), command: '/missing' });
    client.close();
    await vi.advanceTimersByTimeAsync(2000);
    expect(child.kill).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Grok ACP rechecks PID at its force-kill timer', async () => {
    const { GrokAcpClient } = await import('../../../src/providers/grok-build-acp.ts');
    vi.useFakeTimers();
    const child = fixture(); child.pid = 123;
    const client = new GrokAcpClient({ cwd: process.cwd(), command: '/missing' });
    client.close(); child.pid = undefined;
    await vi.advanceTimersByTimeAsync(2000);
    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
  });

  it('DeepSeek RPC abort refuses both signals and rejects pending requests', async () => {
    const { DshJsonRpcClient } = await import('../../../tools/providers/deepseek-harness-transport.mjs');
    vi.useFakeTimers();
    const child = fixture();
    const client = new DshJsonRpcClient({ cwd: process.cwd(), dshHome: process.cwd(), projectPatch: '/missing', routePatch: '/missing' });
    client.start();
    const checked = expect(client.request('fixture', {})).rejects.toThrow('closed');
    client.abort();
    await vi.advanceTimersByTimeAsync(1000);
    await checked;
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('DeepSeek headless timeout refuses TERM and KILL and retains timeout error', async () => {
    const { runDshHeadless } = await import('../../../tools/providers/deepseek-harness-transport.mjs');
    vi.useFakeTimers();
    const child = fixture();
    const checked = expect(runDshHeadless({ prompt: 'fixture', cwd: process.cwd(), dshHome: process.cwd(), projectPatch: '/missing', routePatch: '/missing',
      version: '0.1.1-rc.2', timeoutMs: 10, terminateGraceMs: 10 })).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(20);
    child.emit('close', -2);
    await checked;
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('Antigravity timeout refuses delivery and retains timeout error', async () => {
    const { runAntigravity } = await import('../../../tools/providers/antigravity-transport.mjs');
    vi.useFakeTimers();
    const child = fixture();
    const checked = expect(runAntigravity('fixture', { timeoutMs: 10 })).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(10);
    await checked;
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('OMP RPC failed spawn rejects readiness without child or group signaling', async () => {
    const { OmpRpcClient } = await import('../../../tools/providers/omp-transport.mjs');
    const child = fixture();
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const client = new OmpRpcClient({ binary: '/missing' });
    const checked = expect(client.ready).rejects.toMatchObject({ code: 'ENOENT' });
    child.emit('error', enoent());
    client.kill('SIGTERM'); client.kill('SIGKILL');
    child.emit('close', -2);
    await checked;
    expect(child.kill).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  it.each(['stop', 'cancel'])('REPL %s clears its failed child without signaling', async operation => {
    const { REPLChat } = await import('../../../tools/daemon/repl-chat.mjs');
    const child = fixture();
    const repl = new REPLChat({ outputHandler: () => {} });
    repl.running = true;
    repl.activeProcess = child;
    if (operation === 'stop') repl.stop(); else repl._handleCommand('/cancel');
    expect(repl.activeProcess).toBe(operation === 'stop' ? null : child);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('daemon task cancel reports refused delivery; shutdown clears the task without signaling', async () => {
    const { AgentSupervisor } = await import('../../../tools/daemon/agent-supervisor.mjs');
    vi.useFakeTimers();
    const child = fixture();
    const supervisor = new AgentSupervisor();
    supervisor.running.set('fixture', { process: child, task: {} });
    expect(supervisor.cancel('fixture')).toBe(false);
    const pending = supervisor.shutdown(10);
    await vi.advanceTimersByTimeAsync(110);
    await pending;
    expect(supervisor.runningCount).toBe(0);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('daemon task timeout clears its failed task without signaling', async () => {
    const { AgentSupervisor } = await import('../../../tools/daemon/agent-supervisor.mjs');
    vi.useFakeTimers();
    const child = fixture();
    const supervisor = new AgentSupervisor({ taskTimeout: 10 });
    const timeout = vi.fn(); supervisor.on('task:timeout', timeout);
    supervisor.submit('fixture');
    await vi.advanceTimersByTimeAsync(10);
    expect(timeout).toHaveBeenCalledOnce();
    expect(supervisor.runningCount).toBe(0);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('chat handler timeout returns its error response without signaling', async () => {
    const { ChatHandler } = await import('../../../tools/messaging/chat-handler.mjs');
    vi.useFakeTimers();
    const child = fixture();
    const pending = new ChatHandler({ timeoutMs: 10 }).processMessage('fixture', { platform: 'fixture', chatId: 'fixture' });
    await vi.advanceTimersByTimeAsync(10);
    expect(await pending).toMatchObject({ response: 'Error: AI response timed out' });
    expect(child.kill).not.toHaveBeenCalled();
  });
});

describe('remaining bounded cleanup boundaries', () => {
  function fixture() {
    const child = failedChild();
    mockSpawn.mockReturnValue(child);
    return child;
  }
  async function root() {
    const directory = await mkdtemp(path.join(tmpdir(), 'signal-boundary-'));
    roots.push(directory);
    return directory;
  }

  it('Codex login child error rejects without signaling its failed spawn', async () => {
    const directory = await root();
    vi.stubEnv('CODEX_HOME', directory);
    const { loginInProfile } = await import('../../../src/mcp/adapters/codex-runtime.ts');
    const child = fixture();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const checked = expect(loginInProfile('failed-spawn', { apiKey: 'synthetic-fixture-key' })).rejects.toThrow('ENOENT');
    await vi.waitFor(() => expect(child.listenerCount('error')).toBeGreaterThan(0));
    child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    await checked;
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('hang reporter refuses group and child delivery for a failed spawn at both deadlines', async () => {
    const { run } = await import('../../../tools/ci/run-with-hang-report.mjs');
    vi.useFakeTimers();
    const child = fixture();
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    // Diagnostic ps itself is stubbed, so this test never samples other users' processes.
    mockSpawnSync.mockReturnValue({ stdout: '', status: 0 });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const pending = run({ timeoutMs: 10, graceMs: 10, command: ['/missing'] });
      await vi.advanceTimersByTimeAsync(20);
      child.emit('error', new Error('spawn ENOENT'));
      expect(await pending).toBe(124);
      expect(child.kill).not.toHaveBeenCalled();
      expect(kill).not.toHaveBeenCalled();
    } finally { mockSpawnSync.mockReset(); }
  });

  it.each([undefined, 123])('sandbox self-test timeout signals only a valid PID at its deadline, then reports failed startup (%s)', async pid => {
    const loader = await import('../../../src/gates/providers/loader.ts');
    loader.configureIsolationSandboxForTests({ bwrapPath: process.execPath });
    vi.useFakeTimers();
    const child = fixture();
    child.pid = pid;
    try {
      const pending = loader.probeIsolationSandbox();
      expect(mockSpawn).toHaveBeenCalled();
      // The self-test deadline is 15s; an earlier error would bypass cleanup.
      await vi.advanceTimersByTimeAsync(14_999);
      expect(child.kill).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(child.kill.mock.calls).toEqual(pid === undefined ? [] : [['SIGKILL']]);
      child.emit('error', new Error('spawn ENOENT'));
      expect(await pending).toMatchObject({ ok: false, reason: expect.stringContaining('failed to start') });
      expect(child.kill.mock.calls).toEqual(pid === undefined ? [] : [['SIGKILL']]);
    } finally { loader.configureIsolationSandboxForTests(null); }
  });

  it.each(['timeout', 'abort', 'overflow'])('isolated provider %s retains refusal status without signaling a failed spawn', async trigger => {
    const loader = await import('../../../src/gates/providers/loader.ts');
    const { readFile } = await import('node:fs/promises');
    const bundleRoot = path.resolve('test/fixtures/gates-example-extension');
    const manifest = JSON.parse(await readFile(path.join(bundleRoot, 'manifest.json'), 'utf8'));
    const review = JSON.parse(await readFile(path.join(bundleRoot, 'gate-providers/example-review.json'), 'utf8'));
    // Pin both sandbox binaries so the test never depends on host bwrap/prlimit.
    loader.configureIsolationSandboxForTests({ bwrapPath: process.execPath, prlimitPath: process.execPath });
    // Only the prerequisite sandbox capability observation is synthetic,
    // including the memory-cap evidence the self-test requires (#2846). The
    // real provider loader, digest/allowlist checks and rejection path run.
    mockSpawnSync.mockImplementation((_binary, _args, options) => ({ status: 0,
      stdout: JSON.stringify({ env: {}, visible: [], ns: Object.fromEntries(JSON.parse(options.input).namespaces.map(name => [name, 'fixture-private-namespace'])),
        memory: { dataSoftBytes: loader.GATE_PROVIDER_MAX_DATA_BYTES, dataHardBytes: loader.GATE_PROVIDER_MAX_DATA_BYTES,
          heapLimitBytes: 128 * 1024 * 1024, allocationBlocked: true } }),
    }));
    vi.useFakeTimers();
    const child = fixture();
    const abort = new AbortController();
    try {
      const pending = loader.loadGateBundleProviders(bundleRoot, manifest, { allowBundleProviders: true,
        allowlist: [{ bundleId: manifest.id, providerId: manifest.gateProviders[0].id, ...review }],
        timeoutMs: 10, maxOutputBytes: 1, signal: abort.signal,
      });
      const checked = expect(pending).rejects.toMatchObject({ code: trigger === 'timeout' ? 'timeout' : trigger === 'abort' ? 'cancelled' : 'invalid-module' });
      expect(child.listenerCount('error')).toBeGreaterThan(0);
      if (trigger === 'timeout') await vi.advanceTimersByTimeAsync(10);
      else if (trigger === 'abort') abort.abort();
      else child.stdout.emit('data', Buffer.from('too much output'));
      await checked;
      expect(child.kill).not.toHaveBeenCalled();
    } finally { loader.configureIsolationSandboxForTests(null); mockSpawnSync.mockReset(); }
  });

  it.each([undefined, 123])('context validation timeout signals only a valid PID and reports a failed fixture run (%s)', async pid => {
    const { main } = await import('../../../tools/validation/claude-context-repro.mjs');
    const directory = await root();
    const child = fixture();
    child.pid = pid;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.useFakeTimers();
    const pending = main(['--skip-copy', '--workdir', directory, '--claude-bin', '/missing', '--timeout-ms', '10']);
    await vi.waitFor(() => expect(child.listenerCount('error')).toBeGreaterThan(0), { interval: 1 });
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    expect(child.kill.mock.calls).toEqual(pid === undefined ? [] : [['SIGTERM']]);
    child.emit('close', -2);
    expect(await pending).toBe(1);
  });
});

it('channel command timeout refuses TERM and KILL and retains its failed update status', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'signal-channel-')); roots.push(directory);
  vi.stubEnv('AIWG_CONFIG', directory);
  vi.stubEnv('AIWG_GIT_TIMEOUT_MS', '10');
  await writeFile(path.join(directory, 'channel.json'), JSON.stringify({ channel: 'edge', edgePath: directory }));
  const { updateEdge } = await import('../../../src/channel/manager.mjs');
  const child = failedChild();
  mockSpawn.mockReturnValue(child);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => {});
  vi.useFakeTimers();
  const pending = updateEdge();
  await vi.waitFor(() => expect(child.listenerCount('error')).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(5010);
  await pending;
  expect(exit).toHaveBeenCalledWith(1);
  expect(child.kill).not.toHaveBeenCalled();
});

it('keeps the native ChildProcess kill boundary confined to the shared guard throughout src and tools', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const bypasses = [];
  // PTYs and the launcher/client facade methods are different APIs. Every
  // ChildProcess call, including standalone executable tools, shares the guard.
  const otherApis = new Set(['process', 'this._pty', 'session.pty', 's.pty', 'this', 'this.sessionLauncher']);
  for (const directory of ['src', 'tools']) {
    const entries = await readdir(directory, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(?:ts|mjs)$/.test(entry.name) || /\.test\./.test(entry.name)) continue;
      const filename = path.join(entry.parentPath, entry.name);
      if (path.resolve(filename) === path.resolve('src/process/signal-child.mjs')) continue;
      const source = await readFile(filename, 'utf8');
      for (const match of source.matchAll(/([\w.]+)(?:\?\.|\.)kill\s*\(/g)) {
        if (!otherApis.has(match[1])) bypasses.push(`${filename}: ${match[0]}`);
      }
    }
  }
  expect(bypasses).toEqual([]);
});

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('import lease refuses malformed owner PID %s before its liveness probe', async pid => {
  const { hostname } = await import('node:os');
  const { mkdir, readFile } = await import('node:fs/promises');
  const { acquireImportLease, importLeasePath } = await import('../../../src/sessions/import-lease.ts');
  const directory = await mkdtemp(path.join(tmpdir(), 'signal-lease-')); roots.push(directory);
  const database = path.join(directory, 'catalog.sqlite');
  const lock = importLeasePath(database);
  await mkdir(lock);
  const bytes = JSON.stringify({ contractVersion: '1.0.0', runId: 'malformed', pid, host: hostname(),
    startedAt: '2000-01-01T00:00:00.000Z', heartbeatAt: '2000-01-01T00:00:00.000Z' });
  await writeFile(path.join(lock, 'owner.json'), bytes);
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
  await expect(acquireImportLease(database, 'contender', { waitMs: 0, staleMs: 1 })).rejects.toMatchObject({ code: 'IMPORT_LOCKED' });
  expect(kill).not.toHaveBeenCalled();
  expect(await readFile(path.join(lock, 'owner.json'), 'utf8')).toBe(bytes);
});
